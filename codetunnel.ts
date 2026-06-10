/**
 * demo-tunnel.ts  ─  Local port forwarding ("SSH tunnel")
 *
 * Run:  npx ts-node src/demo-tunnel.ts
 *
 * What this demonstrates:
 *  - SSH's "direct-tcpip" channel type
 *  - How tools like `ssh -L 5432:db-host:5432 bastion` work internally
 *  - Building a local TCP server that forwards bytes through an SSH channel
 *
 * Practical use: connect to a database, Redis, or any internal service
 * that isn't directly reachable, by going through an SSH bastion/jumphost.
 *
 * Traffic flow:
 *   local app → localhost:localPort
 *       → [SSH direct-tcpip channel on the SSH connection]
 *           → remote SSH server
 *               → remoteHost:remotePort (inside the remote network)
 */

import * as net from "net";
import { SSHClient } from "./SSHClient.js";
import { Client } from "ssh2";

const SSH_CONFIG = {
  host: "127.0.0.1",
  port: 2222,
  username: "demo",
  privateKeyPath: `${process.env.HOME}/.ssh/id_rsa`,
};

// What remote service to forward to (via the SSH server's network)
const FORWARD_CONFIG = {
  remoteHost: "localhost",  // as seen from the SSH server
  remotePort: 80,           // e.g. an nginx on the remote box
  localPort: 8080,          // we'll listen here locally
};

async function createTunnel(rawClient: Client): Promise<net.Server> {
  return new Promise((resolve) => {
    const server = net.createServer((localSocket) => {
      console.log(`  ↳ New local connection → forwarding to ${FORWARD_CONFIG.remoteHost}:${FORWARD_CONFIG.remotePort}`);

      // ── This is the key part: forwardOut opens a "direct-tcpip" SSH channel
      //    The remote SSH daemon will then connect to remoteHost:remotePort
      //    and bridge the bytes.
      rawClient.forwardOut(
        "127.0.0.1",             // source address (what the server sees as the originator)
        localSocket.remotePort!, // source port
        FORWARD_CONFIG.remoteHost,
        FORWARD_CONFIG.remotePort,
        (err, stream) => {
          if (err) {
            console.error("  ✗ Forward failed:", err.message);
            localSocket.destroy();
            return;
          }

          // Bidirectional pipe: local socket ↔ SSH channel ↔ remote service
          localSocket.pipe(stream).pipe(localSocket);

          stream.on("close", () => localSocket.destroy());
          localSocket.on("close", () => stream.destroy());
        }
      );
    });

    server.listen(FORWARD_CONFIG.localPort, "127.0.0.1", () => {
      resolve(server);
    });
  });
}

async function main() {
  // We need access to the raw ssh2 Client for forwardOut,
  // so we'll access it via a small workaround.
  const ssh = new SSHClient();

  console.log("\n🔐 Connecting …");
  await ssh.connect(SSH_CONFIG);
  console.log("✅ Connected\n");

  // Access private client — in real code expose it or subclass SSHClient
  const rawClient: Client = (ssh as any).client;

  console.log(
    `📡 Tunnel open: localhost:${FORWARD_CONFIG.localPort} → (SSH) → ${FORWARD_CONFIG.remoteHost}:${FORWARD_CONFIG.remotePort}`
  );
  console.log(`   Try: curl http://localhost:${FORWARD_CONFIG.localPort}/\n`);

  const server = await createTunnel(rawClient);

  // Keep alive for 20 seconds so you can test manually, then clean up.
  await new Promise<void>((resolve) => setTimeout(resolve, 20_000));

  server.close();
  ssh.disconnect();
  console.log("\n🔌 Tunnel closed.\n");
}

main().catch((err) => {
  console.error("\n❌ Fatal:", err.message);
  process.exit(1);
});