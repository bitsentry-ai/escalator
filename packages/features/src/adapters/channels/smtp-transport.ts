import { lookup } from "node:dns/promises";
import { connect, type TLSSocket, type ConnectionOptions } from "node:tls";
import { createTransport } from "nodemailer";
import { emailCredentialsSchema } from "../../contracts/email-credentials.js";
import { withoutControlCharacters } from "../../contracts/text.js";
import type { EmailTransport } from "./email.js";
import { abortable } from "./abortable.js";
import { allPublicAddresses } from "./public-address.js";
type Resolve = (host: string) => Promise<{ address: string; family: number }[]>;
const failure = () => new Error("Email submission failed");
/** No control characters in the subject, bounded sizes, and an Escalator message id. */
function assertSafeMessage(message: {
  subject: string;
  text: string;
  messageId: string;
}) {
  if (
    !withoutControlCharacters(message.subject) ||
    message.subject.length > 500 ||
    Buffer.byteLength(message.text) > 24576 ||
    !/^<[a-f0-9]{64}@escalator\.invalid>$/.test(message.messageId)
  )
    throw failure();
}
/** Resolves once the TLS handshake succeeds with a verified certificate. */
function secureConnected(socket: TLSSocket): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    socket.once("secureConnect", () =>
      socket.authorized ? resolve() : reject(failure()),
    );
    socket.once("error", () => reject(failure()));
    socket.once("close", () => reject(failure()));
  });
}
/** Accepted only when the server accepted exactly the one recipient and rejected none. */
function submissionOutcome(
  result: { accepted?: unknown[]; rejected?: unknown[] },
  to: string,
): "accepted" | "unknown" {
  return result.accepted?.length === 1 &&
    result.accepted[0] === to &&
    !result.rejected?.length
    ? "accepted"
    : "unknown";
}
/** Only explicit SMTP negative replies prove refusal; lost replies are ambiguous. */
function smtpFailureOutcome(error: unknown): "rejected" | "retry" | "unknown" {
  const code =
    error && typeof error === "object" && "responseCode" in error
      ? error.responseCode
      : undefined;
  if (typeof code !== "number" || !Number.isInteger(code)) return "unknown";
  if (code >= 500 && code <= 599) return "rejected";
  if (code >= 400 && code <= 499) return "retry";
  return "unknown";
}
/** One public peer, verified implicit TLS, no pooling/proxy/fallback or URL content. */
export class PublicSmtpTransport implements EmailTransport {
  constructor(
    private readonly resolve: Resolve = (host) => lookup(host, { all: true }),
    private readonly socket: (
      options: ConnectionOptions,
    ) => TLSSocket = connect,
    private readonly mailer: typeof createTransport = createTransport,
  ) {}
  async send(
    credentials: Parameters<EmailTransport["send"]>[0],
    message: Parameters<EmailTransport["send"]>[1],
    signal: AbortSignal,
  ): ReturnType<EmailTransport["send"]> {
    const parsed = emailCredentialsSchema.safeParse(credentials);
    if (!parsed.success) throw failure();
    const c = parsed.data;
    assertSafeMessage(message);
    const controller = new AbortController();
    let peer: TLSSocket | undefined;
    let mail: ReturnType<typeof createTransport> | undefined;
    const abort = () => {
      controller.abort();
      peer?.destroy();
    };
    const timer = setTimeout(abort, 10000);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    try {
      controller.signal.throwIfAborted();
      const addresses = await abortable(
        this.resolve(c.host),
        controller.signal,
        failure,
      );
      if (!allPublicAddresses(addresses)) throw failure();
      controller.signal.throwIfAborted();
      const address = addresses[0];
      const socket = this.socket({
        host: address.address,
        port: 465,
        servername: c.host,
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
      });
      peer = socket;
      // Always consume socket errors; never emit provider details to logs.
      socket.on("error", () => {
        /* Error details deliberately discarded. */
      });
      await abortable(secureConnected(socket), controller.signal, failure);
      controller.signal.throwIfAborted();
      mail = this.mailer({
        host: c.host,
        port: 465,
        secure: true,
        getSocket: (_options, callback) =>
          callback(null, { connection: socket, secured: true }),
        auth: { type: "login", user: c.username, pass: c.password },
        forceAuth: true,
        name: "escalator.invalid",
        pool: false,
        tls: {
          servername: c.host,
          rejectUnauthorized: true,
          minVersion: "TLSv1.2",
        },
        connectionTimeout: 10000,
        greetingTimeout: 5000,
        socketTimeout: 10000,
        maxResponseSize: 65536,
        maxRecipients: 1,
        logger: false,
        debug: false,
        transactionLog: false,
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      const result = await abortable(
        mail.sendMail({
          from: { address: c.from, name: "" },
          to: [{ address: c.to, name: "" }],
          envelope: { from: c.from, to: [c.to] },
          subject: message.subject,
          text: message.text,
          messageId: message.messageId,
          disableFileAccess: true,
          disableUrlAccess: true,
        }),
        controller.signal,
        failure,
      );
      controller.signal.throwIfAborted();
      return submissionOutcome(result, c.to);
    } catch (error) {
      if (controller.signal.aborted) return "unknown";
      return smtpFailureOutcome(error);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      peer?.destroy();
      mail?.close();
    }
  }
}
