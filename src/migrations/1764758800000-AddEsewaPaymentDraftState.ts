import { MigrationInterface, QueryRunner, TableColumn } from "typeorm";

export class AddEsewaPaymentDraftState1764758800000 implements MigrationInterface {
  name = "AddEsewaPaymentDraftState1764758800000";

  async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn("orders", "clear_cart_after_payment"))) {
      await queryRunner.addColumn("orders", new TableColumn({
        name: "clear_cart_after_payment",
        type: "tinyint",
        default: 0,
        isNullable: false,
      }));
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn("orders", "clear_cart_after_payment")) {
      await queryRunner.dropColumn("orders", "clear_cart_after_payment");
    }
  }
}
