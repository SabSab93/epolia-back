/*
  Warnings:

  - You are about to drop the column `media_type` on the `student_portfolio_items` table. All the data in the column will be lost.
  - You are about to drop the column `media_url` on the `student_portfolio_items` table. All the data in the column will be lost.
  - Added the required column `specialty_id` to the `student_portfolio_items` table without a default value. This is not possible if the table is not empty.
  - Made the column `title` on table `student_portfolio_items` required. This step will fail if there are existing NULL values in that column.

*/
-- AlterTable
ALTER TABLE "student_portfolio_items" DROP COLUMN "media_type",
DROP COLUMN "media_url",
ADD COLUMN     "specialty_id" UUID NOT NULL,
ALTER COLUMN "title" SET NOT NULL;

-- DropEnum
DROP TYPE "PortfolioMediaType";

-- CreateIndex
CREATE INDEX "student_portfolio_items_specialty_id_idx" ON "student_portfolio_items"("specialty_id");

-- AddForeignKey
ALTER TABLE "student_portfolio_items" ADD CONSTRAINT "student_portfolio_items_specialty_id_fkey" FOREIGN KEY ("specialty_id") REFERENCES "specialties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
