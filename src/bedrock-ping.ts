import * as dgram from "node:dgram";
import * as crypto from "node:crypto";

export interface BedrockRawResponse {
  edition: string;
  motdLine1: string;
  motdLine2: string;
  protocolVersion: number;
  versionName: string;
  playerCount: number;
  maxPlayerCount: number;
  serverUniqueId: string;
  gameMode: string;
  nintendoLimited: number;
  ipv4Port: number | null;
  ipv6Port: number | null;
}

const RAKNET_MAGIC = Buffer.from("00ffff00fefefefefdfdfdfd12345678", "hex");
const UNCONNECTED_PING = 0x01;
const UNCONNECTED_PONG = 0x1c;
// id (1) + time (8) + server GUID (8) + magic (16) + string length (2)
const PONG_HEADER_LENGTH = 35;

export async function pingBedrock(
  host: string,
  port: number,
  timeout: number,
): Promise<BedrockRawResponse> {
  return new Promise((resolve, reject) => {
    const client = dgram.createSocket("udp4");
    let settled = false;
    const settle = (err: Error | null, response?: BedrockRawResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandler);
      try {
        client.close();
      } catch {}
      if (err) reject(err);
      else resolve(response!);
    };
    const timeoutHandler = setTimeout(
      () => settle(new Error(`Bedrock ping timed out after ${timeout}ms`)),
      timeout,
    );

    client.on("error", (err) => settle(err));

    // Nothing in here may throw: an exception from a socket listener can't
    // reach the caller, it's an uncaught exception that ends the process. So
    // every read is checked against the length first, and a reply that isn't
    // a pong -- empty, cut short, or from some other UDP service on the port,
    // which auto-detect probes too after a failed Java ping -- rejects.
    client.on("message", (msg) => {
      if (msg.length < PONG_HEADER_LENGTH || msg[0] !== UNCONNECTED_PONG) {
        settle(
          new Error(
            `Invalid Bedrock response: expected an Unconnected Pong, got ${msg.length} bytes`,
          ),
        );
        return;
      }
      if (!msg.subarray(17, 33).equals(RAKNET_MAGIC)) {
        settle(new Error("Invalid RakNet magic"));
        return;
      }

      const stringLength = msg.readUInt16BE(33);
      const body = msg.toString(
        "utf8",
        PONG_HEADER_LENGTH,
        PONG_HEADER_LENGTH + stringLength,
      );

      const parts = body.split(";");
      settle(null, {
        edition: parts[0] || "MCPE",
        motdLine1: parts[1] || "",
        protocolVersion: parseInt(parts[2]) || 0,
        versionName: parts[3] || "",
        playerCount: parseInt(parts[4]) || 0,
        maxPlayerCount: parseInt(parts[5]) || 0,
        serverUniqueId: parts[6] || "",
        motdLine2: parts[7] || "",
        gameMode: parts[8] || "",
        nintendoLimited: parseInt(parts[9]) || 0,
        ipv4Port: parts[10] ? parseInt(parts[10]) : null,
        ipv6Port: parts[11] ? parseInt(parts[11]) : null,
      });
    });

    // Unconnected Ping: id, time, magic, client GUID
    const packet = Buffer.alloc(1 + 8 + 16 + 8);
    packet.writeUInt8(UNCONNECTED_PING, 0);
    packet.writeBigInt64BE(BigInt(Date.now()), 1);
    RAKNET_MAGIC.copy(packet, 9);
    crypto.randomBytes(8).copy(packet, 25);

    try {
      client.send(packet, port, host);
    } catch (err) {
      // An out-of-range port throws here rather than emitting "error".
      settle(err as Error);
    }
  });
}
