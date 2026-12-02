ALTER TABLE "FundEstimate" ADD COLUMN "marketAsOf" DATETIME;
ALTER TABLE "FundEstimate" ADD COLUMN "baseNavDate" DATETIME;
ALTER TABLE "FundEstimate" ADD COLUMN "closeSample" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "FundEstimate_symbol_marketAsOf_closeSample_key"
ON "FundEstimate"("symbol", "marketAsOf", "closeSample");

ALTER TABLE "FundCalibration" ADD COLUMN "sampleAsOf" DATETIME;
