import type { Language, NoticeKind } from "@hirz/contracts";

/**
 * What the server itself says to people, in mails and in channels. The
 * dashboard has its own files; these are the sentences that leave without it.
 */
type Data = Record<string, string>;
type Sentence = (data: Data) => string;
type Words = {
  notices: Record<NoticeKind, Sentence>;
  events: Record<string, Sentence>;
  statuses: Data;
  look: string;
  test: string;
  password: { subject: string; text: string };
  code: { subject: string; text: string };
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

export const words: Record<Language, Words> = {
  en: {
    notices: {
      "request-open": ({ who, project, access }) =>
        access ? `${who} asks for access to ${project}` : `${who} asks to change secrets in ${project}`,
      "request-closed": ({ project, status }) => `Your request in ${project} ${words.en.statuses[status!]}`,
      "request-glass": ({ who, project }) => `Emergency: ${who} went on without an approval in ${project}`,
      reminder: ({ name, project }) => `Time to change ${name} in ${project}`,
      "sync-failed": ({ name, project }) => `The sync ${name} in ${project} has stopped`,
      "connection-failing": ({ name }) => `The connection ${name} does not work any more`,
    },
    events: {
      "secrets.changed": ({ who, count: n, project, environment }) =>
        `${who} changed ${n === "1" ? "one secret" : `${n} secrets`} in ${project}, ${environment}`,
      "secret.due": ({ name, project, environment }) => `Time to change ${name} in ${project}, ${environment}`,
      "request.opened": ({ who, project, access }) =>
        access ? `${who} asks for access to ${project}` : `${who} asks to change secrets in ${project}`,
      "request.closed": ({ who, project, status, emergency }) =>
        emergency
          ? `Emergency: ${who} went on without an approval in ${project}`
          : `The request of ${who} in ${project} ${words.en.statuses[status!]}`,
      "sync.failed": ({ name, project, problem }) => `The sync ${name} in ${project} has stopped: ${problem}`,
      "sync.recovered": ({ name, project }) => `The sync ${name} in ${project} works again`,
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
    code: { subject: "Your sign-in code", text: "Your code is {code}. It works for three minutes." },
    settings: "Choose which mails you get",
  },
  ar: {
    notices: {
      "request-open": ({ who, project, access }) =>
        access ? `${x(who)} يطلب الوصول إلى ${x(project)}` : `${x(who)} يطلب تغيير أسرار في ${x(project)}`,
      "request-closed": ({ project, status }) => `طلبك في ${x(project)} ${words.ar.statuses[status!]}`,
      "request-glass": ({ who, project }) => `طارئ: ${x(who)} أكمل من غير موافقة في ${x(project)}`,
      reminder: ({ name, project }) => `حان وقت تغيير ${x(name)} في ${x(project)}`,
      "sync-failed": ({ name, project }) => `توقفت المزامنة ${x(name)} في ${x(project)}`,
      "connection-failing": ({ name }) => `الاتصال ${x(name)} لم يعد يعمل`,
    },
    events: {
      "secrets.changed": ({ who, count: n, project, environment }) =>
        `${x(who)} غيّر ${count(n!, "سرًا واحدًا", "سرّين", "أسرار", "سرًا")} في ${x(project)}، ${x(environment)}`,
      "secret.due": ({ name, project, environment }) => `حان وقت تغيير ${x(name)} في ${x(project)}، ${x(environment)}`,
      "request.opened": ({ who, project, access }) =>
        access ? `${x(who)} يطلب الوصول إلى ${x(project)}` : `${x(who)} يطلب تغيير أسرار في ${x(project)}`,
      "request.closed": ({ who, project, status, emergency }) =>
        emergency
          ? `طارئ: ${x(who)} أكمل من غير موافقة في ${x(project)}`
          : `طلب ${x(who)} في ${x(project)} ${words.ar.statuses[status!]}`,
      "sync.failed": ({ name, project, problem }) => `توقفت المزامنة ${x(name)} في ${x(project)}: ${x(problem)}`,
      "sync.recovered": ({ name, project }) => `عادت المزامنة ${x(name)} في ${x(project)} إلى العمل`,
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
    code: { subject: "رمز الدخول", text: "رمزك هو {code}. يعمل لثلاث دقائق." },
    settings: "اختر الرسائل التي تصلك",
  },
};
export const wordsFor = (language: unknown): Words => words[language === "ar" ? "ar" : "en"];
