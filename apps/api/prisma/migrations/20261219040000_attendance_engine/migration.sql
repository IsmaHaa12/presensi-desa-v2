BEGIN;

CREATE TABLE "attendance_qr_uses" (
    "challenge_id" BIGINT NOT NULL,
    "employee_id" BIGINT NOT NULL,
    CONSTRAINT "attendance_qr_uses_pkey" PRIMARY KEY ("challenge_id", "employee_id"),
    CONSTRAINT "attendance_qr_uses_challenge_id_fkey" FOREIGN KEY ("challenge_id")
      REFERENCES "qr_challenges"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "attendance_qr_uses_employee_id_fkey" FOREIGN KEY ("employee_id")
      REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "attendance_qr_uses_employee_id_idx" ON "attendance_qr_uses" ("employee_id");

COMMIT;
