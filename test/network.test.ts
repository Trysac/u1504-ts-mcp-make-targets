import { once } from "node:events";
import { type AddressInfo, connect as connectTo, createServer, Server, Socket } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpServer } from "../src/index.js";
import { createFolder, MemoryClient, removeFolder, writeIn, writeMakefile } from "./helpers.js";

const originalConnect = Socket.prototype.connect;
const originalListen = Server.prototype.listen;

let folder: string;
let opened: string[];

beforeEach(async () => {
  folder = await createFolder();
  opened = [];
  // The real functions still run; each use is written down first.
  Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
    opened.push("connect");
    return Reflect.apply(originalConnect, this, args);
  } as typeof originalConnect;
  Server.prototype.listen = function (this: Server, ...args: unknown[]) {
    opened.push("listen");
    return Reflect.apply(originalListen, this, args);
  } as typeof originalListen;
});

afterEach(async () => {
  Socket.prototype.connect = originalConnect;
  Server.prototype.listen = originalListen;
  await removeFolder(folder);
});

function networkResources(): string[] {
  return process.getActiveResourcesInfo().filter((name) => /^(TCP|UDP)/.test(name));
}

describe("network", { timeout: 60_000 }, () => {
  it("opens no network socket", async () => {
    // A listener on 127.0.0.1 and one connection to it prove that the measure sees both.
    const listener = createServer();
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const socket = connectTo((listener.address() as AddressInfo).port, "127.0.0.1");
    const [accepted] = (await once(listener, "connection")) as [Socket];
    expect(opened).toEqual(["listen", "connect"]);
    opened = [];
    let connections = 0;
    listener.on("connection", () => {
      connections += 1;
    });
    const before = networkResources();
    expect(before.length).toBeGreaterThan(0);

    const server = new McpServer({
      makefilePath: await writeMakefile(folder),
      allowlistPath: await writeIn(folder, "targets.txt", "build\n"),
      timeoutMs: 20_000,
    });
    const client = new MemoryClient(server);
    await client.request("initialize", { protocolVersion: "2025-06-18" });
    await client.request("tools/list");
    expect((await client.call("build")).result?.isError).toBe(false);
    await client.call(join("..", "deploy"));

    expect(opened).toEqual([]);
    expect(networkResources()).toEqual(before);
    expect(connections).toBe(0);

    await client.close();
    accepted.destroy();
    socket.destroy();
    listener.close();
  });
});
