import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from "typeorm";

@Entity("vendor_support_conversations")
export class VendorSupportConversation {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "int", name: "vendor_user_id", unique: true })
  vendorUserId!: number;

  @Column({ type: "varchar", length: 20, default: "open" })
  status!: "open" | "resolved";

  @CreateDateColumn({ name: "created_at" })
  createdAt!: Date;

  @UpdateDateColumn({ name: "updated_at" })
  updatedAt!: Date;
}

@Entity("vendor_support_messages")
export class VendorSupportMessage {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "int", name: "conversation_id" })
  conversationId!: number;

  @Column({ type: "int", name: "sender_user_id" })
  senderUserId!: number;

  @Column({ type: "varchar", length: 20, name: "sender_role" })
  senderRole!: "vendor" | "admin";

  @Column({ type: "text" })
  body!: string;

  @Column({ type: "datetime", name: "read_at", nullable: true })
  readAt!: Date | null;

  @CreateDateColumn({ name: "created_at" })
  createdAt!: Date;
}
