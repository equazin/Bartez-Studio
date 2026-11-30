import { adminOk, adminServerError, authorizeAdminRequest } from "../../../../lib/admin-api.ts";
import { getDb } from "../../../../lib/db.ts";
import { listAdminConversations } from "../../../../lib/whatsapp/conversation-list.ts";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await authorizeAdminRequest(request);
  if (auth.response) return auth.response;

  try {
    const conversations = await listAdminConversations(getDb());

    return adminOk({ conversations });
  } catch (error) {
    return adminServerError("listar conversaciones de whatsapp", error);
  }
}
