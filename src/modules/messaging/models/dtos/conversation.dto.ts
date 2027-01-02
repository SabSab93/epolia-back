export interface IConversationDto {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  status: 'OPEN' | 'ACCOUNT_SUSPENDED' | 'EXCHANGES_SUSPENDED' | 'UNAVAILABLE';
  counterpart: {
    role: 'CUSTOMER' | 'STUDENT';
    firstName: string | null;
  };
}

export interface IInboxConversationDto extends IConversationDto {
  preview?:
    { withdrawn: true } | { withdrawn: false; mine: boolean; text: string };
}
