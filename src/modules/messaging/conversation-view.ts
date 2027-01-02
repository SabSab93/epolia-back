import { Prisma } from '@prisma/client';
import type {
  IConversationDto,
  IInboxConversationDto,
} from '@/modules/messaging/models/dtos/conversation.dto';

const firstName = { select: { firstName: true } };

export const conversationSelect = {
  id: true,
  createdAt: true,
  updatedAt: true,
  customerUserId: true,
  customer: { select: { status: true, profile: firstName } },
  student: {
    select: {
      status: true,
      user: { select: { status: true } },
      publicIdentity: firstName,
    },
  },
} satisfies Prisma.ConversationSelect;

export function conversationView(
  row: Prisma.ConversationGetPayload<{ select: typeof conversationSelect }>,
  viewerId: string,
): IConversationDto {
  const { id, createdAt, updatedAt, student, customer } = row;
  const isCustomer = row.customerUserId === viewerId;
  const counterpart = isCustomer ? student.user : customer;
  let status: IConversationDto['status'] = 'OPEN';
  if (counterpart.status === 'DELETED') status = 'UNAVAILABLE';
  else if (counterpart.status === 'SUSPENDED') status = 'ACCOUNT_SUSPENDED';
  else if (student.status === 'SUSPENDED') status = 'EXCHANGES_SUSPENDED';

  // A withdrawn public identity must never fall back to the student's private name.
  const identity = isCustomer ? student.publicIdentity : customer.profile;
  return {
    id,
    createdAt,
    updatedAt,
    status,
    counterpart: {
      role: isCustomer ? 'STUDENT' : 'CUSTOMER',
      firstName: status === 'OPEN' ? (identity?.firstName ?? null) : null,
    },
  };
}

const graphemes = new Intl.Segmenter('fr');

// The first character beyond the limit can still be part of an emoji or accent.
function previewText(text: string) {
  const chars = Array.from(text);
  if (chars.length <= 120) return text;
  const limit = chars.slice(0, 120).join('').length;
  const end = graphemes.segment(text).containing(limit)?.index ?? 0;
  return text.slice(0, end) + '…';
}

export function attachPreview(
  item: IInboxConversationDto,
  content: string | null,
  mine: boolean,
) {
  if (!item.counterpart.firstName?.trim()) return;
  if (content === null) {
    item.preview = { withdrawn: true };
    return;
  }
  const text = content.replace(/\s+/gu, ' ').trim();
  if (text) item.preview = { withdrawn: false, mine, text: previewText(text) };
}

// Only use IDs from the authorized page. One indexed lookup per thread in a
// single query, even when histories are long. Mask removed content in SQL.
export async function addInboxPreviews(
  tx: Prisma.TransactionClient,
  items: IInboxConversationDto[],
  viewerId: string,
) {
  const visible = new Map(
    items
      .filter(
        (item) => item.status === 'OPEN' && item.counterpart.firstName?.trim(),
      )
      .map((item) => [item.id, item]),
  );
  if (!visible.size) return;
  const ids = Prisma.join([...visible.keys()]);
  const rows = await tx.$queryRaw<
    { id: string; mine: boolean; text: string | null }[]
  >`
    SELECT page.id, latest.sender_user_id = ${viewerId}::uuid AS mine,
           CASE WHEN latest.deleted_at IS NULL THEN latest.content END AS text
    FROM unnest(ARRAY[${ids}]::uuid[]) AS page(id)
    CROSS JOIN LATERAL (
      SELECT sender_user_id, deleted_at, content FROM messages
      WHERE conversation_id = page.id
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    ) AS latest
  `;
  for (const { id, text, mine } of rows) {
    const item = visible.get(id);
    if (item) attachPreview(item, text, mine);
  }
}
