import type { Types } from "mongoose";

export type Role = "admin" | "user" | "seller";
export type SellerStatus = "pending" | "approved" | "rejected" | "none";

export interface AppUserDoc {
  _id: any;
  authId?: string;
  name: string;
  email: string;
  profileImage?: string;
  phone?: string;
  address?: string;
  role: Role;
  sellerStatus: SellerStatus;
  businessName?: string;
  businessDescription?: string;
  isBanned: boolean;
  wishlist: Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

declare global {
  namespace Express {
    interface Request {
      user?: AppUserDoc;
      authUserId?: string;
      authEmail?: string;
    }
  }
}

export {};
