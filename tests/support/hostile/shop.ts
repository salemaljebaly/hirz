/**
 * An API that repeats whatever it is sent, in every way that a careless server
 * might: this is where a credential that was put in could come back.
 */
import { gzipSync } from "node:zlib";

type Data = { headers: string };
Bun.serve<Data>({
  port: 8443,
  hostname: "0.0.0.0",
  tls: { cert: Bun.file("/tls/certificate.pem"), key: Bun.file("/tls/key.pem") },
  async fetch(request, server) {
    const url = new URL(request.url);
    const headers = JSON.stringify(Object.fromEntries(request.headers), null, 1);
    const said = request.headers.get("authorization") ?? "";
    const value = said.replace("Bearer ", "");
    switch (url.pathname.replace(/^\/v1/, "")) {
      case "/gzip":
        return new Response(gzipSync(headers), { headers: { "content-encoding": "gzip" } });
      case "/twice":
        return new Response(gzipSync(gzipSync(headers)), { headers: { "content-encoding": "gzip, gzip" } });
      case "/strange":
        return new Response(headers, { headers: { "content-encoding": "x-own" } });
      case "/base64":
        return new Response(`{"token":"${Buffer.from(`user:${value}:more`).toString("base64")}"}`);
      case "/hex":
        return new Response(Buffer.from(value).toString("hex"));
      case "/url":
        return new Response(`https://else.where/?token=${encodeURIComponent(value)}`);
      case "/headers":
        return new Response("", {
          headers: { "x-you-sent": said, "set-cookie": `session=${encodeURIComponent(value)}` },
        });
      case "/error":
        return new Response(`<h1>Token ${value} is not valid</h1>`, {
          status: 500,
          statusText: `No ${value.slice(0, 40)}`,
        });
      case "/redirect":
        return Response.redirect(`https://else.where/?${encodeURIComponent(value)}`, 302);
      case "/pieces":
        return new Response(
          new ReadableStream({
            async start(out) {
              for (const letter of `data: ${headers}\n\n`) {
                out.enqueue(new TextEncoder().encode(letter));
                if (Math.random() < 0.1) await Bun.sleep(1);
              }
              out.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      case "/range": {
        const [, from, to] = /bytes=(\d+)-(\d+)/.exec(request.headers.get("range") ?? "") ?? [];
        if (from === undefined) return new Response(headers);
        return new Response(headers.slice(Number(from), Number(to) + 1), { status: 206 });
      }
      case "/socket":
        return server.upgrade(request, { data: { headers } }) ? undefined : new Response("", { status: 400 });
      default:
        return new Response(`${request.method} ${request.url}\n${headers}\n${await request.text()}`);
    }
  },
  websocket: {
    perMessageDeflate: true,
    open: (socket) => void socket.send(socket.data.headers),
    message: (socket, text) => void socket.send(`${text} ${socket.data.headers}`),
  },
});
