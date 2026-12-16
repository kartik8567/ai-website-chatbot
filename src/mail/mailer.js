// Outbound email behind a tiny interface: send({ to, subject, text }) -> { id }.
// SMTP via nodemailer when SMTP_URL is set (Mailpit locally, SES/Postmark/etc. in production);
// otherwise a memory mailer that records messages (tests, or a deployment without email).

import nodemailer from "nodemailer";

export class SmtpMailer {
  constructor(url, from) {
    this.from = from;
    this.transport = nodemailer.createTransport(url, { pool: true, maxConnections: 3 });
  }

  async send({ to, subject, text }) {
    const info = await this.transport.sendMail({ from: this.from, to, subject, text });
    return { id: info.messageId };
  }

  close() {
    this.transport.close();
  }
}

export class MemoryMailer {
  constructor() {
    this.sent = [];
  }

  async send(msg) {
    this.sent.push(msg);
    return { id: `memory-${this.sent.length}` };
  }

  close() {}
}

export function createMailer(env, brand) {
  return env.SMTP_URL ? new SmtpMailer(env.SMTP_URL, brand.mailFrom) : new MemoryMailer();
}
