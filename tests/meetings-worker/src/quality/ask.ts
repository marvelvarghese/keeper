import type { ChatDepth, GetChatResponse, PublicChatMessage } from "@saas/contracts/chat";
import { Conversation } from "@meetings-worker/chat/conversation";
import type { Env } from "@meetings-worker/env";
import { FakeState } from "../conversation-fakes.js";
import { uuidOf } from "../harness.js";
import { ASKER, TODAY, type Workspace } from "./workspace.js";

/** One question as the asker, in a conversation of its own, answered to its end. */
export async function ask({ world }: Workspace, text: string, depth: ChatDepth): Promise<PublicChatMessage> {
  const states = new Map<string, FakeState>();
  const objects = new Map<string, Conversation>();
  const objectFor = (name: string): Conversation => {
    if (!objects.has(name)) {
      states.set(name, new FakeState());
      objects.set(name, new Conversation(states.get(name) as unknown as DurableObjectState, world.env as Env));
    }
    return objects.get(name)!;
  };
  world.env.CONVERSATION = {
    idFromName: (name: string) => ({ name }),
    get: ({ name }: { name: string }) => ({ fetch: (input: Request | string, init?: RequestInit) => objectFor(name).fetch(input instanceof Request ? input : new Request(input, init)) }),
  } as unknown as DurableObjectNamespace;
  const chat = (await world.call("POST", "/chats", { actor: ASKER, body: {} })).body.data.chat.id as string;
  const sent = await world.call("POST", `/chats/${chat}/messages`, { actor: ASKER, body: { text, day: TODAY, depth } });
  if (sent.status !== 202) throw new Error(`not taken: ${sent.status} ${JSON.stringify(sent.body)}`);
  const id = uuidOf(chat);
  for (const state = states.get(id)!; state.alarm !== null; ) {
    state.alarm = null;
    await objectFor(id).alarm();
  }
  return ((await world.call("GET", `/chats/${chat}`, { actor: ASKER })).body.data as GetChatResponse).messages.at(-1)!;
}
