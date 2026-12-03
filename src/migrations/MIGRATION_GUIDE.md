# Database migration workflow

Schema changes belong in timestamped TypeORM migrations. Do not turn on `synchronize`.

## Commands

```bash
# Check which migrations are pending/applied
npm run migration:show

# Create an empty migration for hand-written SQL
npm run migration:create -- src/migrations/DescribeChange

# Or generate a migration by comparing entity metadata with the configured database
npm run migration:generate -- src/migrations/DescribeChange

# Apply pending migrations
npm run migration:run

# Revert the most recently applied migration
npm run migration:revert
```

Generated migrations must be reviewed before applying. Keep both `up` and `down` safe and meaningful; never edit a migration that has already been applied in a shared environment.

## SQL migration example

Create a timestamped `.ts` file in this folder and adapt both directions. `up` applies the schema/data change; `down` reverses it.

```ts
import { MigrationInterface, QueryRunner } from "typeorm";

export class AddProductInternalNote1764800000000 implements MigrationInterface {
  name = "AddProductInternalNote1764800000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE products
      ADD COLUMN internal_note TEXT NULL
    `);

    // Backfill existing rows when the new field needs a value.
    await queryRunner.query(`
      UPDATE products
      SET internal_note = ''
      WHERE internal_note IS NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE products DROP COLUMN internal_note`);
  }
}
```

Common MySQL operations inside `up`/`down` are `CREATE TABLE`, `ALTER TABLE ... ADD/MODIFY/DROP COLUMN`, `CREATE INDEX`/`DROP INDEX`, `UPDATE`, `DELETE`, and `DROP TABLE`. For example, a table creation should have a matching `DROP TABLE` in `down`; data deletion should have a deliberate recovery strategy because deleted data cannot be reconstructed automatically.

The baseline migration is an adoption migration: it creates missing entity tables and adds safe missing columns, while its `down` intentionally does not drop tables that may already contain production data.
