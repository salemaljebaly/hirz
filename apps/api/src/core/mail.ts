import type { Settings } from "@hirz/config";
import { createTransport } from "nodemailer";
import type { Log } from "./log";

/** Mails with the same `id` are one mail, however often it had to be sent. */
export type Mail = { to: string; subject: string; text: string; id?: string };
export type SendMail = (mail: Mail) => Promise<void>;

/** Without a mail server the subject is logged, never the text: it holds links that sign people in. */
export function mailer(settings: Settings, log: Log): SendMail {
  if (!settings.SMTP_URL) {
    return async (mail) => log.warn("No mail server is set up, so a mail was not sent", { subject: mail.subject });
  }
  const transport = createTransport(settings.SMTP_URL);
  return async ({ id, ...mail }) => {
    const messageId = id && `<${id}@${new URL(settings.HIRZ_URL).hostname}>`;
    await transport.sendMail({ from: settings.MAIL_FROM, ...mail, ...(messageId && { messageId }) });
  };
}
