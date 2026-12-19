import { describe, it, expect, afterEach } from "vite-plus/test";
import * as dgram from "node:dgram";
import { ping } from "../../src/index.js";
import { createMockBedrockServer, getServerPort } from "../utils.js";

// A UDP socket that answers every datagram with the same fixed reply: what a
// host with some other service on the port (or a broken server) sends back.
async function replyWith(reply: Buffer): Promise<dgram.Socket> {
  const sock = dgram.createSocket("udp4");
  sock.on("message", (_msg, rinfo) =>
    sock.send(reply, rinfo.port, rinfo.address),
  );
  return new Promise((resolve) =>
    sock.bind(0, "127.0.0.1", () => resolve(sock)),
  );
}

const sockets: dgram.Socket[] = [];
afterEach(() => {
  for (const sock of sockets.splice(0)) sock.close();
});

async function pingReply(reply: Buffer, options = {}) {
  const sock = await replyWith(reply);
  sockets.push(sock);
  return ping(`127.0.0.1:${getServerPort(sock)}`, {
    type: "bedrock",
    timeout: 2000,
    ...options,
  });
}

// Each of these used to throw from the socket's "message" listener, where no
// caller can catch it: an uncaught exception that took the process down.
describe("Bedrock replies that aren't a pong", () => {
  it("rejects an empty datagram", async () => {
    await expect(pingReply(Buffer.alloc(0))).rejects.toThrow(
      /invalid bedrock response.*0 bytes/i,
    );
  });

  it("rejects a pong cut short before its header ends", async () => {
    await expect(
      pingReply(Buffer.from([0x1c, 0x00, 0x00, 0x00])),
    ).rejects.toThrow(/invalid bedrock response.*4 bytes/i);
  });

  it("rejects a reply from something that isn't RakNet", async () => {
    await expect(pingReply(Buffer.from("hello"))).rejects.toThrow(
      /invalid bedrock response/i,
    );
  });

  it("fails fast instead of waiting for the timeout", async () => {
    const started = Date.now();
    await expect(
      pingReply(Buffer.alloc(0), { timeout: 5000 }),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("reports both errors when auto-detect falls back to Bedrock", async () => {
    const sock = await replyWith(Buffer.alloc(0));
    sockets.push(sock);
    // Nothing listens on this port over TCP, so the Java ping is refused and
    // auto-detect retries the same port as Bedrock.
    await expect(
      ping(`127.0.0.1:${getServerPort(sock)}`, { timeout: 2000 }),
    ).rejects.toThrow(/both java and bedrock.*invalid bedrock response/i);
  });
});

describe("Bedrock ping", () => {
  it("rejects a port out of range without waiting for the timeout", async () => {
    const started = Date.now();
    await expect(
      ping("127.0.0.1:255565", { type: "bedrock", timeout: 5000 }),
    ).rejects.toThrow(/port/i);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("still parses a well-formed pong", async () => {
    const server = await createMockBedrockServer(
      "MCPE;Line one;712;1.21.40;7;100;12345;Line two;Survival;1;19132;19133;",
    );
    sockets.push(server);
    const res = await ping(`127.0.0.1:${getServerPort(server)}`, {
      type: "bedrock",
      timeout: 2000,
    });
    expect(res.type).toBe("bedrock");
    expect(res.version.name).toBe("1.21.40");
    expect(res.players).toEqual({ online: 7, max: 100 });
    expect(res.motd).toBe("Line one\nLine two");
  });
});
