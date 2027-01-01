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
