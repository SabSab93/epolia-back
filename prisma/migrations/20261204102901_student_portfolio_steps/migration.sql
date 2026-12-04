-- CreateTable
CREATE TABLE "student_portfolio_steps" (
    "id" UUID NOT NULL,
    "portfolio_item_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,

    CONSTRAINT "student_portfolio_steps_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "student_portfolio_steps_portfolio_item_id_position_key" ON "student_portfolio_steps"("portfolio_item_id", "position");

-- AddForeignKey
ALTER TABLE "student_portfolio_steps" ADD CONSTRAINT "student_portfolio_steps_portfolio_item_id_fkey" FOREIGN KEY ("portfolio_item_id") REFERENCES "student_portfolio_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
