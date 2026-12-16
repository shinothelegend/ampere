/** Entry point for the Vercel serverless function; bundled by `npm run build`. */
import { getRequestListener } from "@hono/node-server";
import { app } from "./app.js";

export default getRequestListener(app.fetch);
