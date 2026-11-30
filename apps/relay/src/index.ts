import { RelayServer } from "./relay-server.js";

const port = Number(process.env.PORT ?? "8787") || 8787;
const host = process.env.HOST ?? "0.0.0.0";
const accessKey = process.env.RELAY_ACCESS_KEY;

const server = new RelayServer({
  host,
  port,
  accessKey,
  log: (msg) => console.log(msg)
});

await server.start();

const shutdown = async () => {
  await server.close();
  process.exit(0);
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
