-- Migration: add_remitline_varianceaed_ragembed_vector
-- Applied: 2026-08-24

-- 1. remit_line.variance_aed (WP-80: billed net − payment_amount per line)
ALTER TABLE "remit_line"
  ADD COLUMN IF NOT EXISTS "variance_aed" DECIMAL(12, 2) NOT NULL DEFAULT 0.00;

-- 2. rag_embedding.embedding — requires pgvector extension on the PostgreSQL server.
--    Run the block below once pgvector is installed (apt install postgresql-16-pgvector
--    or equivalent), then re-run prisma generate.
--
-- CREATE EXTENSION IF NOT EXISTS vector;
-- ALTER TABLE "rag_embedding"
--   ADD COLUMN IF NOT EXISTS "embedding" vector(1024);
-- CREATE INDEX IF NOT EXISTS "rag_embedding_hnsw_cosine"
--   ON "rag_embedding" USING hnsw ("embedding" vector_cosine_ops)
--   WITH (m = 16, ef_construction = 64);
