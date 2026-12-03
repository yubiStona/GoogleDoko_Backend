import { MigrationInterface, QueryRunner, TableColumn, TableIndex } from "typeorm";

export class AddEsewaTransactionUuid1764757713000 implements MigrationInterface {
  name = "AddEsewaTransactionUuid1764757713000";

  async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn("orders", "esewa_transaction_uuid"))) {
      await queryRunner.addColumn("orders", new TableColumn({
        name: "esewa_transaction_uuid",
        type: "varchar",
        length: "100",
        isNullable: true,
      }));
    }

    const table = await queryRunner.getTable("orders");
    if (table && !table.indices.some((index) => index.name === "uq_orders_esewa_transaction_uuid")) {
      await queryRunner.createIndex("orders", new TableIndex({
        name: "uq_orders_esewa_transaction_uuid",
        columnNames: ["esewa_transaction_uuid"],
        isUnique: true,
      }));
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const table = await queryRunner.getTable("orders");
    if (table?.indices.some((index) => index.name === "uq_orders_esewa_transaction_uuid")) {
      await queryRunner.dropIndex("orders", "uq_orders_esewa_transaction_uuid");
    }
    if (await queryRunner.hasColumn("orders", "esewa_transaction_uuid")) {
      await queryRunner.dropColumn("orders", "esewa_transaction_uuid");
    }
  }
}
