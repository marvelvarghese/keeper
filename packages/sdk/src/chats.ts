import type {
  ChatProposalResponse,
  ChatResponse,
  CreateChatRequest,
  GetChatResponse,
  ListChatsResponse,
  PublicChat,
  SendChatMessageRequest,
  SendChatMessageResponse,
  StopChatResponse,
  UpdateChatRequest,
} from "@saas/contracts/chat";
import type { RequestOptions, Transport } from "./transport.js";

/**
 * The member's own conversations with the chat (`client.chats`, keeper-chat
 * KH-1). An answer is written after {@link ChatsClient.send} returns: it comes
 * on the conversation's socket (`…/chats/{id}/live`), and is in
 * {@link ChatsClient.get} once it is over.
 */
export class ChatsClient {
  constructor(private readonly transport: Transport) {}

  private path(orgId: string, chatId?: string, action?: string): string {
    const base = `/v1/organizations/${encodeURIComponent(orgId)}/chats`;
    return `${base}${chatId ? `/${encodeURIComponent(chatId)}` : ""}${action ? `/${action}` : ""}`;
  }

  list(orgId: string, query: { limit?: number; cursor?: string } = {}, options: RequestOptions = {}): Promise<ListChatsResponse> {
    return this.transport.request<ListChatsResponse>({ method: "GET", path: this.path(orgId), query: { limit: query.limit, cursor: query.cursor } }, options);
  }

  async create(orgId: string, input: CreateChatRequest = {}, options: RequestOptions = {}): Promise<PublicChat> {
    return (await this.transport.request<ChatResponse>({ method: "POST", path: this.path(orgId), body: input }, options)).chat;
  }

  get(orgId: string, chatId: string, options: RequestOptions = {}): Promise<GetChatResponse> {
    return this.transport.request<GetChatResponse>({ method: "GET", path: this.path(orgId, chatId) }, options);
  }

  async update(orgId: string, chatId: string, input: UpdateChatRequest, options: RequestOptions = {}): Promise<PublicChat> {
    return (await this.transport.request<ChatResponse>({ method: "PATCH", path: this.path(orgId, chatId), body: input }, options)).chat;
  }

  delete(orgId: string, chatId: string, options: RequestOptions = {}): Promise<{ deleted: true }> {
    return this.transport.request<{ deleted: true }>({ method: "DELETE", path: this.path(orgId, chatId) }, options);
  }

  send(orgId: string, chatId: string, input: SendChatMessageRequest, options: RequestOptions = {}): Promise<SendChatMessageResponse> {
    return this.transport.request<SendChatMessageResponse>({ method: "POST", path: this.path(orgId, chatId, "messages"), body: input }, options);
  }

  /** Writes what an answer proposed (KH-4), as the member; or finds that it has changed since, and writes nothing. */
  apply(orgId: string, chatId: string, messageId: string, proposalId: string, options: RequestOptions = {}): Promise<ChatProposalResponse> {
    return this.decide(orgId, chatId, messageId, proposalId, "apply", options);
  }

  /** Takes back what {@link ChatsClient.apply} wrote, while nobody has changed it since. */
  undo(orgId: string, chatId: string, messageId: string, proposalId: string, options: RequestOptions = {}): Promise<ChatProposalResponse> {
    return this.decide(orgId, chatId, messageId, proposalId, "undo", options);
  }

  private decide(orgId: string, chatId: string, messageId: string, proposalId: string, what: "apply" | "undo", options: RequestOptions): Promise<ChatProposalResponse> {
    const path = this.path(orgId, chatId, `messages/${encodeURIComponent(messageId)}/proposals/${encodeURIComponent(proposalId)}/${what}`);
    return this.transport.request<ChatProposalResponse>({ method: "POST", path }, options);
  }

  stop(orgId: string, chatId: string, options: RequestOptions = {}): Promise<StopChatResponse> {
    return this.transport.request<StopChatResponse>({ method: "POST", path: this.path(orgId, chatId, "stop") }, options);
  }
}
