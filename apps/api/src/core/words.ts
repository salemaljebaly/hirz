import type { EventKind, Language, NoticeKind } from "@hirz/contracts";

/**
 * What the server itself says to people, in mails and in channels. The
 * dashboard has its own files; these are the sentences that leave without it.
 */
type Data = Record<string, string>;
type Sentence = (data: Data) => string;
type Words = {
  notices: Record<NoticeKind, Sentence>;
  events: Record<EventKind | "events.lost", Sentence>;
  statuses: Data;
  look: string;
  test: string;
  password: { subject: string; text: string };
  code: { subject: string; text: string };
  confirm: { subject: string; text: string };
  settings: string;
};
/** Keeps names such as PAYMENT_KEY readable inside a sentence that runs from right to left. */
const x = (text: string | undefined) => `\u2068${text ?? ""}\u2069`;
const count = (n: string, one: string, two: string, few: string, many: string) => {
  const last = Number(n) % 100;
  if (n === "1") return one;
  if (n === "2") return two;
  return `${n} ${last >= 3 && last <= 10 ? few : many}`;
};

const ends: Record<Language, Sentence> = {
  en: ({ kind, name, count: n, days, project }) => {
    if (kind === "many") return `${n} certificates in ${project} end soon, or have ended`;
    const whats: Record<string, string> = {
      authority: `The authority ${name}`,
      signing: `The signing certificate ${name}`,
      profile: `The provisioning profile ${name}`,
    };
    const what = whats[kind!] ?? `The certificate for ${name}`;
    return `${what} in ${project} ${days === "0" ? "has ended" : `ends in ${days === "1" ? "a day" : `${days} days`}`}`;
  },
  ar: ({ kind, name, count: n, days, project }) => {
    if (kind === "many") return `${n} شهادة في ${x(project)} تنتهي قريبًا أو انتهت`;
    const whats: Record<string, string> = {
      authority: `سلطة الشهادات ${x(name)}`,
      signing: `شهادة التوقيع ${x(name)}`,
      profile: `ملف التزويد ${x(name)}`,
    };
    const what = whats[kind!] ?? `شهادة ${x(name)}`;
    const left = count(days!, "يوم واحد", "يومين", "أيام", "يومًا");
    const [ended, ending] = kind === "profile" ? ["انتهى", "ينتهي"] : ["انتهت", "تنتهي"];
    return `${what} في ${x(project)} ${days === "0" ? ended : `${ending} بعد ${left}`}`;
  },
};
const asks: Record<Language, Sentence> = {
  en: ({ who, project, access, certificate, signing }) => {
    if (signing) return `${who} asks to sign with ${signing} in ${project}`;
    if (certificate) return `${who} asks for a certificate in ${project}`;
    return access ? `${who} asks for access to ${project}` : `${who} asks to change secrets in ${project}`;
  },
  ar: ({ who, project, access, certificate, signing }) => {
    if (signing) return `${x(who)} يطلب التوقيع بالمفتاح ${x(signing)} في ${x(project)}`;
    if (certificate) return `${x(who)} يطلب شهادة في ${x(project)}`;
    return access ? `${x(who)} يطلب الوصول إلى ${x(project)}` : `${x(who)} يطلب تغيير أسرار في ${x(project)}`;
  },
};

const sessionEnds: Record<Language, Data> = {
  en: {
    stopped: "somebody stopped it",
    time: "its time was over",
    idle: "nobody used it",
    full: "its recording was full",
    rights: "the right to use it was taken away",
    changed: "the account was changed",
    failed: "it could not be recorded any more",
  },
  ar: {
    stopped: "أوقفها أحدهم",
    time: "انتهى وقتها",
    idle: "لم يستعملها أحد",
    full: "امتلأ تسجيلها",
    rights: "سُحب حق استعمالها",
    changed: "تغيّر الحساب",
    failed: "تعذّر الاستمرار في تسجيلها",
  },
};

export const words: Record<Language, Words> = {
  en: {
    notices: {
      "request-open": (data) => asks.en(data),
      "request-closed": ({ project, status }) => `Your request in ${project} ${words.en.statuses[status!]}`,
      "request-glass": ({ who, project }) => `Emergency: ${who} went on without an approval in ${project}`,
      reminder: ({ name, project }) => `Time to change ${name} in ${project}`,
      "sync-failed": ({ name, project }) => `The sync ${name} in ${project} has stopped`,
      "connection-failing": ({ name }) => `The connection ${name} does not work any more`,
      "lease-stuck": ({ name, project }) => `A credential of ${name} in ${project} could not be taken away`,
      "rotation-failed": ({ name, project }) => `The rotation ${name} in ${project} does not work`,
      "gateway-offline": ({ name }) => `The gateway ${name} is offline`,
      "gateway-online": ({ name }) => `The gateway ${name} is back`,
      "decoy-used": ({ name, project }) => `Somebody used the decoy ${name} in ${project}`,
      "agent-asks": ({ agent, title }) => `The agent ${agent} needs your approval: ${title}`,
      "certificate-ending": (data) => ends.en(data),
      "delivery-failed": ({ name, to, project }) =>
        `The certificate for ${name} in ${project} does not arrive at ${to}`,
      "leaks-found": ({ name, project, count: n }) =>
        n === "1" ? `A secret leaked into ${name} (${project})` : `${n} secrets leaked into ${name} (${project})`,
      "repository-failed": ({ name, project }) => `The repository ${name} in ${project} cannot be read any more`,
      "account-failed": ({ name, project }) => `Nobody can sign in at ${name} in ${project} any more`,
      "account-unchanged": ({ name, project }) =>
        `Somebody has seen the credential of ${name} in ${project}, and it could not be changed`,
      "accounts-found": ({ name, project, count: n }) =>
        n === "1"
          ? `One new account was found at ${name} (${project})`
          : `${n} new accounts were found at ${name} (${project})`,
      "payment-failed": ({ place }) => `The payment for ${place} did not work. Look at the card, or enter another one`,
      "plan-ended": ({ place }) => `${place} is on the free plan now, because it was not paid. Nothing was deleted`,
      "requests-over": ({ place, max }) => `${place} used more than the ${max} requests of its plan this month`,
    },
    events: {
      "secrets.changed": ({ who, count: n, project, environment }) =>
        `${who} changed ${n === "1" ? "one secret" : `${n} secrets`} in ${project}, ${environment}`,
      "secret.due": ({ name, project, environment }) => `Time to change ${name} in ${project}, ${environment}`,
      "request.opened": (data) => asks.en(data),
      "request.closed": ({ who, project, status, emergency }) =>
        emergency
          ? `Emergency: ${who} went on without an approval in ${project}`
          : `The request of ${who} in ${project} ${words.en.statuses[status!]}`,
      "sync.failed": ({ name, project, problem }) => `The sync ${name} in ${project} has stopped: ${problem}`,
      "sync.recovered": ({ name, project }) => `The sync ${name} in ${project} works again`,
      "lease.stuck": ({ dynamic, name, project, problem }) =>
        `The credential ${name} of ${dynamic} in ${project} could not be taken away: ${problem}`,
      "rotation.done": ({ name, project }) => `The rotation ${name} in ${project} made a new credential`,
      "rotation.failed": ({ name, project, problem }) => `The rotation ${name} in ${project} does not work: ${problem}`,
      "decoy.used": ({ name, project, address }) =>
        `Somebody used the decoy ${name} in ${project}${address ? ` from ${address}` : ""}`,
      "key.rotated": ({ name, project, version }) => `The encryption key ${name} in ${project} has version ${version}`,
      "key.removing": ({ name, project }) => `The encryption key ${name} in ${project} will be deleted`,
      "events.lost": ({ project }) => `Some events of ${project} could not be kept`,
      "certificate.issued": ({ name, project }) => `A certificate for ${name} was issued in ${project}`,
      "certificate.renewed": ({ name, project }) => `The certificate for ${name} in ${project} was renewed`,
      "certificate.revoked": ({ name, project }) => `The certificate for ${name} in ${project} was revoked`,
      "certificate.failed": ({ name, project, problem }) =>
        `No new certificate came for ${name} in ${project}: ${problem}`,
      "certificates.found": ({ count: n, project }) =>
        n === "1" ? `A certificate was found for ${project}` : `${n} certificates were found for ${project}`,
      "certificate.delivered": ({ name, to, project }) => `The certificate for ${name} in ${project} is now at ${to}`,
      "delivery.failed": ({ name, to, project, problem }) =>
        `The certificate for ${name} in ${project} does not arrive at ${to}: ${problem}`,
      "delivery.recovered": ({ name, to, project }) =>
        `The certificate for ${name} in ${project} arrives at ${to} again`,
      "certificate.ending": (data) => ends.en(data),
      "authority.ending": (data) => ends.en({ ...data, kind: "authority" }),
      "leaks.found": ({ name, count: n, project }) =>
        n === "1" ? `A secret leaked into ${name} (${project})` : `${n} secrets leaked into ${name} (${project})`,
      "leak.closed": ({ title, name, as }) =>
        as === "changed"
          ? `The ${title} that leaked into ${name} opens nothing any more`
          : `The ${title} in ${name} may stay`,
      "repository.failed": ({ name, project, problem }) =>
        `The repository ${name} in ${project} cannot be read: ${problem}`,
      "repository.recovered": ({ name, project }) => `The repository ${name} in ${project} is read again`,
      "session.started": ({ who, name, project }) => `${who} started a session with ${name} (${project})`,
      "session.ended": ({ name, project, why }) =>
        `A session with ${name} (${project}) ended${why === "closed" ? "" : `: ${sessionEnds.en[why!] ?? why}`}`,
      "session.refused": ({ who, name, project, command }) =>
        `${who} tried something at ${name} (${project}) that is not allowed there: ${command}`,
      "account.failed": ({ name, project, problem }) => `Nobody can sign in at ${name} in ${project}: ${problem}`,
      "account.recovered": ({ name, project }) => `One can sign in at ${name} in ${project} again`,
      "account.unchanged": ({ name, project, problem }) =>
        `The credential of ${name} in ${project} was not changed after a session: ${problem}`,
      "accounts.found": ({ name, project, count: n }) =>
        n === "1"
          ? `One new account was found at ${name} (${project})`
          : `${n} new accounts were found at ${name} (${project})`,
      "webhook.test": ({ project }) => `This is a test. Events of ${project} arrive here`,
    },
    statuses: {
      approved: "was approved",
      merged: "was approved and is saved",
      refused: "was refused",
      canceled: "was taken back",
      outdated: "was approved, but somebody changed the same secrets meanwhile, so nothing was saved",
    },
    look: "Open in Hirz",
    test: "This is a test",
    password: {
      subject: "Choose a new password",
      text: "Open this link within 30 minutes to choose a new password:\n\n{url}\n\nIf you did not ask for this, do nothing.",
    },
    confirm: {
      subject: "Confirm your address",
      text: "Open this link within an hour to finish your account:\n\n{url}\n\nIf you did not make an account, do nothing.",
    },
    code: { subject: "Your sign-in code", text: "Your code is {code}. It works for three minutes." },
    settings: "Choose which mails you get",
  },
  ar: {
    notices: {
      "request-open": (data) => asks.ar(data),
      "request-closed": ({ project, status }) => `طلبك في ${x(project)} ${words.ar.statuses[status!]}`,
      "request-glass": ({ who, project }) => `طارئ: ${x(who)} أكمل من غير موافقة في ${x(project)}`,
      reminder: ({ name, project }) => `حان وقت تغيير ${x(name)} في ${x(project)}`,
      "sync-failed": ({ name, project }) => `توقفت المزامنة ${x(name)} في ${x(project)}`,
      "connection-failing": ({ name }) => `الاتصال ${x(name)} لم يعد يعمل`,
      "lease-stuck": ({ name, project }) => `تعذّر سحب بيانات دخول من ${x(name)} في ${x(project)}`,
      "rotation-failed": ({ name, project }) => `التدوير ${x(name)} في ${x(project)} لا يعمل`,
      "gateway-offline": ({ name }) => `البوابة ${x(name)} غير متصلة`,
      "gateway-online": ({ name }) => `عادت البوابة ${x(name)} إلى الاتصال`,
      "decoy-used": ({ name, project }) => `أحدهم استعمل الفخ ${x(name)} في ${x(project)}`,
      "agent-asks": ({ agent, title }) => `الوكيل ${x(agent)} ينتظر موافقتك: ${x(title)}`,
      "certificate-ending": (data) => ends.ar(data),
      "delivery-failed": ({ name, to, project }) => `شهادة ${x(name)} في ${x(project)} لا تصل إلى ${x(to)}`,
      "leaks-found": ({ name, project, count: n }) =>
        n === "1" ? `تسرّب سر إلى ${x(name)} (${x(project)})` : `أسرار تسرّبت إلى ${x(name)} (${x(project)}): ${n}`,
      "repository-failed": ({ name, project }) => `لم نعد نستطيع قراءة المستودع ${x(name)} في ${x(project)}`,
      "account-failed": ({ name, project }) => `لم يعد أحد يستطيع الدخول إلى ${x(name)} في ${x(project)}`,
      "account-unchanged": ({ name, project }) =>
        `رأى أحدهم بيانات الدخول إلى ${x(name)} في ${x(project)}، ولم نستطع تغييرها`,
      "accounts-found": ({ name, project, count: n }) =>
        n === "1" ? `وُجد حساب جديد في ${x(name)} (${x(project)})` : `حسابات جديدة في ${x(name)} (${x(project)}): ${n}`,
      "payment-failed": ({ place }) => `لم تنجح دفعة ${x(place)}. راجع البطاقة أو أدخل غيرها`,
      "plan-ended": ({ place }) => `${x(place)} الآن على الخطة المجانية لأنها لم تُدفع. لم يُحذف شيء`,
      "requests-over": ({ place, max }) => `استعملت ${x(place)} أكثر من ${x(max)} طلب في خطتها هذا الشهر`,
    },
    events: {
      "secrets.changed": ({ who, count: n, project, environment }) =>
        `${x(who)} غيّر ${count(n!, "سرًا واحدًا", "سرّين", "أسرار", "سرًا")} في ${x(project)}، ${x(environment)}`,
      "secret.due": ({ name, project, environment }) => `حان وقت تغيير ${x(name)} في ${x(project)}، ${x(environment)}`,
      "request.opened": (data) => asks.ar(data),
      "request.closed": ({ who, project, status, emergency }) =>
        emergency
          ? `طارئ: ${x(who)} أكمل من غير موافقة في ${x(project)}`
          : `طلب ${x(who)} في ${x(project)} ${words.ar.statuses[status!]}`,
      "sync.failed": ({ name, project, problem }) => `توقفت المزامنة ${x(name)} في ${x(project)}: ${x(problem)}`,
      "sync.recovered": ({ name, project }) => `عادت المزامنة ${x(name)} في ${x(project)} إلى العمل`,
      "lease.stuck": ({ dynamic, name, project, problem }) =>
        `تعذّر سحب ${x(name)} من ${x(dynamic)} في ${x(project)}: ${x(problem)}`,
      "rotation.done": ({ name, project }) => `التدوير ${x(name)} في ${x(project)} أنشأ بيانات دخول جديدة`,
      "rotation.failed": ({ name, project, problem }) => `التدوير ${x(name)} في ${x(project)} لا يعمل: ${x(problem)}`,
      "decoy.used": ({ name, project, address }) =>
        `أحدهم استعمل الفخ ${x(name)} في ${x(project)}${address ? ` من ${x(address)}` : ""}`,
      "key.rotated": ({ name, project, version }) => `صار لمفتاح التشفير ${x(name)} في ${x(project)} النسخة ${version}`,
      "key.removing": ({ name, project }) => `سيُحذف مفتاح التشفير ${x(name)} في ${x(project)}`,
      "events.lost": ({ project }) => `تعذّر حفظ بعض أحداث ${x(project)}`,
      "certificate.issued": ({ name, project }) => `صدرت شهادة لـ ${x(name)} في ${x(project)}`,
      "certificate.renewed": ({ name, project }) => `جُدّدت شهادة ${x(name)} في ${x(project)}`,
      "certificate.revoked": ({ name, project }) => `أُبطلت شهادة ${x(name)} في ${x(project)}`,
      "certificate.failed": ({ name, project, problem }) =>
        `لم تصل شهادة جديدة لـ ${x(name)} في ${x(project)}: ${x(problem)}`,
      "certificates.found": ({ count: n, project }) =>
        `وجدنا ${count(n!, "شهادة واحدة", "شهادتين", "شهادات", "شهادة")} لمشروع ${x(project)}`,
      "certificate.delivered": ({ name, to, project }) => `وصلت شهادة ${x(name)} في ${x(project)} إلى ${x(to)}`,
      "delivery.failed": ({ name, to, project, problem }) =>
        `شهادة ${x(name)} في ${x(project)} لا تصل إلى ${x(to)}: ${x(problem)}`,
      "delivery.recovered": ({ name, to, project }) => `عادت شهادة ${x(name)} في ${x(project)} تصل إلى ${x(to)}`,
      "certificate.ending": (data) => ends.ar(data),
      "authority.ending": (data) => ends.ar({ ...data, kind: "authority" }),
      "leaks.found": ({ name, count: n, project }) =>
        n === "1" ? `تسرّب سر إلى ${x(name)} (${x(project)})` : `أسرار تسرّبت إلى ${x(name)} (${x(project)}): ${n}`,
      "leak.closed": ({ title, name, as }) =>
        as === "changed"
          ? `${x(title)} الذي تسرّب إلى ${x(name)} لم يعد يفتح شيئًا`
          : `${x(title)} في ${x(name)} مسموح ببقائه`,
      "repository.failed": ({ name, project, problem }) =>
        `لا يمكن قراءة المستودع ${x(name)} في ${x(project)}: ${x(problem)}`,
      "repository.recovered": ({ name, project }) => `عادت قراءة المستودع ${x(name)} في ${x(project)}`,
      "session.started": ({ who, name, project }) => `بدأ ${x(who)} جلسة مع ${x(name)} (${x(project)})`,
      "session.ended": ({ name, project, why }) =>
        `انتهت جلسة مع ${x(name)} (${x(project)})${why === "closed" ? "" : `: ${sessionEnds.ar[why!] ?? x(why)}`}`,
      "session.refused": ({ who, name, project, command }) =>
        `حاول ${x(who)} في ${x(name)} (${x(project)}) شيئًا غير مسموح هناك: ${x(command)}`,
      "account.failed": ({ name, project, problem }) =>
        `لا أحد يستطيع الدخول إلى ${x(name)} في ${x(project)}: ${x(problem)}`,
      "account.recovered": ({ name, project }) => `عاد الدخول إلى ${x(name)} في ${x(project)} ممكنًا`,
      "account.unchanged": ({ name, project, problem }) =>
        `لم تتغير بيانات الدخول إلى ${x(name)} في ${x(project)} بعد جلسة: ${x(problem)}`,
      "accounts.found": ({ name, project, count: n }) =>
        n === "1" ? `وُجد حساب جديد في ${x(name)} (${x(project)})` : `حسابات جديدة في ${x(name)} (${x(project)}): ${n}`,
      "webhook.test": ({ project }) => `هذه تجربة. أحداث ${x(project)} تصل إلى هنا`,
    },
    statuses: {
      approved: "تمت الموافقة عليه",
      merged: "تمت الموافقة عليه وحُفظ",
      refused: "رُفض",
      canceled: "سُحب",
      outdated: "تمت الموافقة عليه، لكن أحدًا غيّر الأسرار نفسها في الأثناء، فلم يُحفظ شيء",
    },
    look: "افتح في حِرز",
    test: "هذه تجربة",
    password: {
      subject: "اختر كلمة مرور جديدة",
      text: "افتح هذا الرابط خلال 30 دقيقة لاختيار كلمة مرور جديدة:\n\n{url}\n\nإن لم تطلب هذا فلا تفعل شيئًا.",
    },
    confirm: {
      subject: "أكّد عنوانك",
      text: "افتح هذا الرابط خلال ساعة لإكمال حسابك:\n\n{url}\n\nإن لم تنشئ حسابًا فلا تفعل شيئًا.",
    },
    code: { subject: "رمز الدخول", text: "رمزك هو {code}. يعمل لثلاث دقائق." },
    settings: "اختر الرسائل التي تصلك",
  },
};
export const wordsFor = (language: unknown): Words => words[language === "ar" ? "ar" : "en"];
