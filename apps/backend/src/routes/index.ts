// Gắn mọi router của backend
import { Router } from "express";
import auth from "./auth.routes";
import inbox from "./inbox.routes";
import workspace from "./workspace.routes";
import bot from "./bot.routes";
import channel from "./channel.routes";
import webchat from "./webchat.routes";
import internal from "./internal.routes";
import { queueBoard } from "./queues.routes";

export function routes(): Router {
  const r = Router();
  r.use(auth, inbox, workspace, bot, channel, webchat, internal, queueBoard());
  return r;
}
