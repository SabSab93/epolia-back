export interface IMessageDto {
  id: string;
  mine: boolean;
  createdAt: Date;
  content: string | null;
  deletedAt: Date | null;
  withdrawUntil: Date | null;
}
