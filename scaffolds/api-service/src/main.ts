import { createService } from "./server.ts";

const port = Number(process.env["PORT"] ?? 3000);

createService().listen(port, () => {
  console.log(`scaffold-title listens on http://localhost:${String(port)}`);
});
