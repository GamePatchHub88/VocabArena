const { MongoClient } = require("mongodb"), crypto = require("crypto"), seed = require("./seed.js");
let cli;
const db = async () => { cli = cli || new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 10, serverSelectionTimeoutMS: 8000 }).connect().catch(e => { cli = null; throw e; }); return (await cli).db(process.env.MONGODB_DB || "vocab_arena"); };
let ready, adminOk = false;   // تهيئة تُنفَّذ مرة واحدة لكل نسخة تشغيل (وليس في كل طلب)
const init = d => ready = ready || Promise.allSettled([
  d.collection("users").createIndex({ id: 1 }), d.collection("users").createIndex({ ln: 1 }), d.collection("users").createIndex({ xp: -1 }),
  d.collection("attempts").createIndex({ uid: 1, ts: -1 }), d.collection("attempts").createIndex({ ts: -1 })]);
const SEC = process.env.JWT_SECRET || "";
const mac = b => crypto.createHmac("sha256", SEC).update(b).digest("base64url");
const tok = (u, ttl = 30 * 864e5, imp = false) => { const b = Buffer.from(JSON.stringify({ id: u.id, exp: Date.now() + ttl, ...(imp ? { imp: 1 } : {}) })).toString("base64url"); return b + "." + mac(b); };
const verify = t => { try { const [b, s] = t.split("."), e = mac(b); if (s.length !== e.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(e))) return null; const p = JSON.parse(Buffer.from(b, "base64url")); return p.exp > Date.now() ? p : null; } catch { return null; } };
const hp = (p, s = crypto.randomBytes(16).toString("hex")) => s + ":" + crypto.scryptSync(p, s, 32).toString("hex");
const cp = (p, h) => { try { const [s, k] = h.split(":"); return crypto.timingSafeEqual(Buffer.from(hp(p, s).split(":")[1], "hex"), Buffer.from(k, "hex")); } catch { return false; } };
const toU = D => D.map(u => ({ n: u[0], w: u[1].split(";").map(p => { const i = p.indexOf("="); return { e: p.slice(0, i), a: p.slice(i + 1) }; }) }));
const vf = u => u.role === "admin" ? u.verified !== false : u.verified === true;   // شارة التوثيق: افتراضية للمشرف، وبمنح المشرف لغيره
const ONLINE = 150e3;   // يُعدّ «نشطاً» إن ظهر خلال آخر دقيقتين ونصف
const isOn = u => !!u.seen && Date.now() - u.seen < ONLINE;
const avUrl = u => u && u.av ? "/api/av?id=" + u.id + "&v=" + (u.avt || 0) : "";   // الصورة تُحمَّل منفصلة وتُخزَّن في المتصفح
const strip = ({ hash, _id, ln, avt, ...r }) => ({ ...r, av: avUrl({ id: r.id, av: r.av, avt }), verified: vf(r), on: isOn(r) });
const stripA = u => ({ ...strip(u), hasAv: !!u.av });   // الصورة صارت رابطاً خفيفاً فلا حاجة لحذفها
const okImg = img => img.length <= 40000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(img);
const okName = n => /^[\w\u0600-\u06FF.-]{3,20}$/.test(n);
let CF = null, BC = null;   // ذاكرة مؤقتة قصيرة داخل النسخة: الإعدادات 15ث، اللوحة 10ث
const getCf = async C => {
  if (CF && Date.now() - CF.t < 15e3) return CF.v;
  let cf = await C.findOne({ _id: "main" });
  if (!cf) {
    cf = { _id: "main", cfg: { site: "Vocab Arena", sw: 10, reg: true }, secs: [{ id: "s1", n: "الصف الأول الثانوي", avail: true, units: toU(seed) }] };
    try { await C.insertOne(cf); } catch { cf = await C.findOne({ _id: "main" }); }
  }
  CF = { v: cf, t: Date.now() }; return cf;
};
const getBoard = async (U, AT) => {
  if (BC && Date.now() - BC.t < 10e3) return BC.v;
  const since = Date.now() - 7 * 864e5;
  const [stats, wkA, top0] = await Promise.all([
    AT.aggregate([{ $group: { _id: "$uid", best: { $max: "$sc" }, n: { $sum: 1 } } }]).toArray(),
    AT.aggregate([{ $match: { ts: { $gte: since } } }, { $group: { _id: "$uid", wx: { $sum: "$sc" } } }]).toArray(),
    U.find({ banned: { $ne: true } }).sort({ xp: -1 }).limit(20).toArray()]);
  const sm = Object.fromEntries(stats.map(x => [x._id, x])), wm = Object.fromEntries(wkA.map(x => [x._id, x.wx]));
  const topW = wkA.sort((a, b) => b.wx - a.wx).slice(0, 20).map(x => x._id);
  const have = new Set(top0.map(u => u.id)), more = topW.filter(i => !have.has(i));
  const top = more.length ? top0.concat(await U.find({ id: { $in: more }, banned: { $ne: true } }).toArray()) : top0;
  const v = top.map(u => ({ id: u.id, name: u.name, xp: u.xp || 0, best: sm[u.id]?.best || 0, n: sm[u.id]?.n || 0, wx: wm[u.id] || 0, av: avUrl(u), verified: vf(u), on: isOn(u) }));
  BC = { v, t: Date.now() }; return v;
};
const str = (v, n) => String(v ?? "").slice(0, n);
const clean = secs => (Array.isArray(secs) ? secs : []).slice(0, 30).map(s => ({
  id: str(s.id, 30), n: str(s.n, 60), avail: !!s.avail,
  units: (Array.isArray(s.units) ? s.units : []).slice(0, 100).map(u => ({ n: str(u.n, 80), w: (Array.isArray(u.w) ? u.w : []).slice(0, 3000).map(w => ({ e: str(w.e, 80), a: str(w.a, 120) })) }))
}));

module.exports = async (req, res) => {
  const send = (c, o) => res.status(c).json(o);
  try {
    if (!SEC || !process.env.MONGODB_URI) return send(500, { error: "متغيرات البيئة MONGODB_URI و JWT_SECRET غير مضبوطة" });
    const d = await db(), U = d.collection("users"), AT = d.collection("attempts"), C = d.collection("config");
    const route = String(req.query.r || ""), b = req.body || {};
    if (route === "av") {   // صورة المستخدم كملف مستقل قابل للتخزين الطويل في المتصفح والحافة
      const t = await U.findOne({ id: String(req.query.id || "") }, { projection: { av: 1 } });
      const m = t && t.av && /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(t.av);
      if (!m) return send(404, { error: "لا توجد صورة" });
      res.setHeader("Content-Type", m[1]); res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      return res.status(200).end(Buffer.from(m[2], "base64"));
    }
    const p = verify((req.headers.authorization || "").slice(7));
    const guest = req.query.g === "1";   // طلب الزائر: يُعامَل كزائر دائماً فيصلح للتخزين المؤقت العام بأمان
    const [cf, found] = await Promise.all([getCf(C), !guest && p ? U.findOne({ id: p.id }) : null]);
    init(d);   // الفهارس تُنشأ في الخلفية دون تعطيل الرد
    if (process.env.ADMIN_PASSWORD && !adminOk && !(await U.findOne({ role: "admin" }))) {
      const n = process.env.ADMIN_USERNAME || "admin";
      await U.insertOne({ id: "u1", name: n, ln: n.toLowerCase(), hash: hp(process.env.ADMIN_PASSWORD), role: "admin", at: Date.now(), xp: 0, weak: {} });
    }
    adminOk = true;
    const user = found && !found.banned ? found : null;
    // علامة النشاط: نسجّل آخر ظهور (بحد أقصى مرة كل 30 ثانية لتخفيف الكتابة في القاعدة)
    if (user && (!user.seen || Date.now() - user.seen > 30e3)) { user.seen = Date.now(); await U.updateOne({ id: user.id }, { $set: { seen: user.seen } }); }
    if (route === "ping") return send(200, { ok: 1 });

    if (route === "register") {
      if (!cf.cfg.reg) return send(403, { error: "التسجيل مغلق حالياً" });
      const n = str(b.n, 40).trim(), pw = String(b.p || "");
      if (!/^[\w\u0600-\u06FF.-]{3,20}$/.test(n)) return send(400, { error: "الاسم 3–20 حرفاً بدون مسافات" });
      if (pw.length < 6) return send(400, { error: "كلمة المرور 6 أحرف على الأقل" });
      if (await U.findOne({ ln: n.toLowerCase() })) return send(400, { error: "الاسم مستخدم" });
      const u = { id: "u" + crypto.randomBytes(6).toString("hex"), name: n, ln: n.toLowerCase(), hash: hp(pw), role: "user", at: Date.now(), xp: 0, weak: {} };
      await U.insertOne(u);
      return send(200, { token: tok(u) });
    }
    if (route === "login") {
      const u = await U.findOne({ ln: str(b.n, 40).trim().toLowerCase() });
      if (!u || !cp(String(b.p || ""), u.hash)) return send(401, { error: "بيانات الدخول غير صحيحة" });
      if (u.banned) return send(403, { error: "هذا الحساب محظور" });
      return send(200, { token: tok(u) });
    }
    if (route === "state") {
      const admin = user && user.role === "admin";
      let board = [], my = [];
      if (user) {   // اللوحة والإحصاءات للمسجّلين فقط، وتُجلب بالتوازي بدل التتابع
        const [bd, mine] = await Promise.all([getBoard(U, AT), AT.find({ uid: user.id }).sort({ ts: -1 }).limit(100).toArray()]);
        board = bd; my = mine.reverse();
      }
      const out = {
        cfg: cf.cfg,
        secs: cf.secs.map(s => {
          const uc = s.avail ? s.units.length : 0;
          if (!user) return { id: s.id, n: s.n, avail: !!s.avail, uc, units: [] };   // الزائر لا يحصل على أي كلمات قبل تسجيل الدخول
          return s.avail || admin ? { ...s, uc } : { id: s.id, n: s.n, avail: false, uc: 0, units: [] };
        }),
        me: user && { ...strip(user), imp: !!p.imp }, my, board
      };
      if (admin) {
        const [us, at] = await Promise.all([U.find({}).sort({ at: 1 }).toArray(), AT.find({}).sort({ ts: -1 }).limit(500).toArray()]);
        out.users = us.map(stripA);
        out.att = at.reverse();
      }
      // الزائر: نسخة عامة مخزّنة على الحافة (تُحدَّث كل 20 ثانية) ⇒ تحميل فوري. أما المسجّل فلا تُخزَّن بياناته أبداً.
      res.setHeader("Cache-Control", guest ? "public, s-maxage=20, stale-while-revalidate=300" : "private, no-store");
      return send(200, out);
    }
    if (route === "act") {
      if (!user) return send(401, { error: "سجّل دخولك أولاً" });
      const a = b.a;
      if (a !== "fav" && a !== "goal" && a !== "cpw") BC = null;   // أي تغيير يؤثر على اللوحة يُبطل نسختها المؤقتة
      if (a === "cpw") { if (String(b.p || "").length < 6) return send(400, { error: "كلمة المرور قصيرة" }); await U.updateOne({ id: user.id }, { $set: { hash: hp(String(b.p)) } }); return send(200, { ok: 1 }); }
      if (a === "att") {
        if (p.imp) return send(200, { ok: 1 });   // المشرف المتصفّح بحساب طالب لا يغيّر نتائجه ولا نقاطه
        const n = Math.min(1000, Math.max(1, +b.n || 1)), ok = Math.min(n, Math.max(0, +b.ok || 0)), sc = Math.min(100000, Math.max(0, +b.sc || 0));
        const weak = {}; Object.entries(b.weak || {}).slice(0, 500).forEach(([k, v]) => { if (+v > 0) weak[str(k, 80).replace(/[.$]/g, "")] = Math.min(99, +v | 0); });
        const day = new Date().toISOString().slice(0, 10);   // اليوم بتوقيت UTC (يطابق ما يحسبه المتصفح)
        const bonus = b.daily === true && user.dly !== day && n >= 5 && ok >= Math.ceil(n * 0.6) ? 50 : 0;
        await AT.insertOne({ uid: user.id, name: user.name, sec: str(b.sec, 30), ts: Date.now(), sc: sc + bonus, ok, n, tot: +b.tot || 0, avg: +b.avg || 0, mode: str(b.mode, 4), daily: bonus ? 1 : 0 });
        await U.updateOne({ id: user.id }, { $inc: { xp: sc + bonus }, $set: bonus ? { weak, dly: day } : { weak } });
        return send(200, { ok: 1, bonus });
      }
      if (a === "avatar") {
        const img = String(b.img || "");
        if (!img) { await U.updateOne({ id: user.id }, { $unset: { av: "", avt: "" } }); return send(200, { ok: 1 }); }
        if (img.length > 40000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(img)) return send(400, { error: "الصورة غير صالحة أو كبيرة جداً" });
        await U.updateOne({ id: user.id }, { $set: { av: img, avt: Date.now() } }); return send(200, { ok: 1 });
      }
      if (a === "rename") {
        const n = str(b.n, 40).trim();
        if (!/^[\w\u0600-\u06FF.-]{3,20}$/.test(n)) return send(400, { error: "الاسم 3–20 حرفاً بدون مسافات" });
        const ex = await U.findOne({ ln: n.toLowerCase() });
        if (ex && ex.id !== user.id) return send(400, { error: "الاسم مستخدم" });
        await U.updateOne({ id: user.id }, { $set: { name: n, ln: n.toLowerCase() } });
        await AT.updateMany({ uid: user.id }, { $set: { name: n } });
        return send(200, { ok: 1 });
      }
      if (a === "goal") { await U.updateOne({ id: user.id }, { $set: { goal: Math.min(1000, Math.max(10, Math.round(+b.n || 100))) } }); return send(200, { ok: 1 }); }
      if (a === "fav") {
        const k = str(b.e, 80).replace(/[.$]/g, "");
        if (!k) return send(400, { error: "كلمة غير صالحة" });
        if (user.fav && user.fav[k]) await U.updateOne({ id: user.id }, { $unset: { ["fav." + k]: "" } });
        else { if (Object.keys(user.fav || {}).length >= 500) return send(400, { error: "وصلت للحد الأقصى للمفضلة" }); await U.updateOne({ id: user.id }, { $set: { ["fav." + k]: 1 } }); }
        return send(200, { ok: 1 });
      }
      if (user.role !== "admin") return send(403, { error: "غير مسموح" });
      const t = b.id && (await U.findOne({ id: b.id }));
      if (a === "content") {
        const c = b.cfg || {};
        await C.updateOne({ _id: "main" }, { $set: { cfg: { site: str(c.site, 40) || "Vocab Arena", sw: Math.min(60, Math.max(3, +c.sw || 10)), reg: !!c.reg, ann: str(c.ann, 300).trim() }, secs: clean(b.secs) } });
        CF = null;
        return send(200, { ok: 1 });
      }
      if (a === "cla") { await AT.deleteMany({}); await U.updateMany({}, { $set: { xp: 0 } }); return send(200, { ok: 1 }); }
      if (a === "cu") {   // إنشاء حساب جديد بواسطة المشرف (يعمل حتى لو كان التسجيل العام مغلقاً)
        const n = str(b.n, 40).trim(), pw = String(b.p || ""), img = String(b.img || "");
        if (!okName(n)) return send(400, { error: "الاسم 3–20 حرفاً بدون مسافات" });
        if (pw.length < 6) return send(400, { error: "كلمة المرور 6 أحرف على الأقل" });
        if (img && !okImg(img)) return send(400, { error: "الصورة غير صالحة أو كبيرة جداً" });
        if (await U.findOne({ ln: n.toLowerCase() })) return send(400, { error: "الاسم مستخدم" });
        const nu = { id: "u" + crypto.randomBytes(6).toString("hex"), name: n, ln: n.toLowerCase(), hash: hp(pw), role: b.role === "admin" ? "admin" : "user", at: Date.now(), xp: 0, weak: {} };
        if (img) { nu.av = img; nu.avt = Date.now(); }
        await U.insertOne(nu);
        return send(200, { ok: 1, id: nu.id });
      }
      if (!t) return send(404, { error: "المستخدم غير موجود" });
      if (a === "eu") {   // تعديل ملف مستخدم: الاسم والصورة والنقاط
        const set = {}, unset = {};
        const n = b.n === undefined ? t.name : str(b.n, 40).trim();
        if (n !== t.name) {
          if (!okName(n)) return send(400, { error: "الاسم 3–20 حرفاً بدون مسافات" });
          const ex = await U.findOne({ ln: n.toLowerCase() });
          if (ex && ex.id !== t.id) return send(400, { error: "الاسم مستخدم" });
          set.name = n; set.ln = n.toLowerCase();
        }
        if (b.xp !== undefined && b.xp !== null && b.xp !== "") set.xp = Math.min(1e7, Math.max(0, Math.round(+b.xp || 0)));
        if (b.img !== undefined) {
          const img = String(b.img || "");
          if (!img) { unset.av = ""; unset.avt = ""; }
          else { if (!okImg(img)) return send(400, { error: "الصورة غير صالحة أو كبيرة جداً" }); set.av = img; set.avt = Date.now(); }
        }
        const upd = {}; if (Object.keys(set).length) upd.$set = set; if (Object.keys(unset).length) upd.$unset = unset;
        if (Object.keys(upd).length) await U.updateOne({ id: t.id }, upd);
        if (set.name) await AT.updateMany({ uid: t.id }, { $set: { name: set.name } });
        return send(200, { ok: 1 });
      }
      if (a === "imp") {   // الدخول بحساب مستخدم: توكن قصير (ساعتان) ومعلَّم بأنه دخول من مشرف
        if (t.id === user.id) return send(400, { error: "أنت داخل بهذا الحساب بالفعل" });
        if (t.banned) return send(400, { error: "هذا الحساب محظور" });
        return send(200, { token: tok(t, 2 * 36e5, true) });
      }
      const admins = await U.countDocuments({ role: "admin" });
      if (a === "role") { if (t.role === "admin" && admins < 2) return send(400, { error: "لا بد من وجود مشرف واحد على الأقل" }); await U.updateOne({ id: t.id }, { $set: { role: t.role === "admin" ? "user" : "admin" } }); }
      else if (a === "ver") await U.updateOne({ id: t.id }, { $set: { verified: !vf(t) } });
      else if (a === "ban") { if (t.id === user.id) return send(400, { error: "لا يمكن" }); await U.updateOne({ id: t.id }, { $set: { banned: !t.banned } }); }
      else if (a === "rpw") { if (String(b.p || "").length < 6) return send(400, { error: "كلمة المرور قصيرة" }); await U.updateOne({ id: t.id }, { $set: { hash: hp(String(b.p)) } }); }
      else if (a === "du") { if (t.id === user.id || (t.role === "admin" && admins < 2)) return send(400, { error: "لا يمكن" }); await U.deleteOne({ id: t.id }); await AT.deleteMany({ uid: t.id }); }
      else return send(400, { error: "أمر غير معروف" });
      return send(200, { ok: 1 });
    }
    return send(404, { error: "غير موجود" });
  } catch (e) { console.error(e); return send(500, { error: "خطأ في الخادم" }); }
};
