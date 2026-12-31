// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the call conversation types. A line marked @ts-expect-error must fail.
import type { CallConversations, Cdrs, Subscription, UBIK } from "@ubik-io/ubik";

export async function callConversations(ubik: UBIK, call: Cdrs.CDRDetail): Promise<void> {
  const conversations: CallConversations = ubik.callConversations();
  const conversation: CallConversations.CallConversation = await conversations.get(
    call.call_conversation_id,
  );
  // @ts-expect-error: the invited user is null once they left the organization
  conversation.invitation_list[0]?.user.fullname;

  const page: CallConversations.MessageList = await conversations.listMessages(conversation.id);
  await conversations.listMessages(conversation.id, page.next_cursor);
  for await (const message of conversations.listMessages(conversation.id)) {
    const each: CallConversations.Message = message;
    // @ts-expect-error: the payload's fields depend on message_type: unknown until checked
    const text: string = each.payload.markdown;
    void text;
    for (const resource of each.resource_list) {
      const type: CallConversations.ResourceType = resource.resource_type;
      const name: string | undefined = resource.ivr?.description;
      // @ts-expect-error: the view is null for another type, or when it can't be read
      const id: string = resource.ivr.id;
      void [type, name, id];
    }
  }

  const request: CallConversations.AddMessageRequest = {
    message_type: "MARKDOWN",
    payload: { markdown: "Done" },
    mention_user_id_list: ["marc.tremblay@example.com"],
  };
  const added: CallConversations.Message = await conversations.addMessage(conversation.id, request);
  // @ts-expect-error: people write MARKDOWN only
  await conversations.addMessage(conversation.id, { ...request, message_type: "CALL_EVENT" });
  // @ts-expect-error: the payload is required
  await conversations.addMessage(conversation.id, { message_type: "MARKDOWN" });
  await conversations.markRead(conversation.id, added.sequence_id);
  await conversations.react(conversation.id, added.id, "👍");
  await conversations.addInvitation(conversation.id, "user-id");

  const subscription: Subscription = await conversations.subscribe(conversation.id, {
    onUpdate: (notice: CallConversations.ChangeNotice) => {
      void conversations.listMessages(notice.id);
    },
  });
  subscription.close();

  // The calls of one conversation.
  const query: Cdrs.ListCDRQuery = {
    filter: {
      operation_list: [
        { field_name: "call_conversation_id", operator: "=", values: [conversation.id] },
      ],
    },
  };
  await ubik.cdrs().list({ list_query: query });
}
