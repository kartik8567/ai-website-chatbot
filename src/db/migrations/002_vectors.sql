-- Dense retrieval: an embedding per chunk, stored next to the chunk in Postgres (pgvector), searched with
-- an HNSW index on cosine distance. BM25 stays in memory in each app process; the two result lists are
-- merged with reciprocal rank fusion (src/retrieval/retriever.js).
CREATE EXTENSION IF NOT EXISTS vector;

-- Which embedder produced a build's vectors (e.g. 'Xenova/bge-small-en-v1.5' or 'hash-384'). A query is
-- only compared with vectors from the same model; a different model means the vector half is skipped.
ALTER TABLE kb_builds ADD COLUMN embedding_model text;

-- 384 dimensions: bge-small-en-v1.5 and the deterministic test embedder. NULL when a build was written
-- without an embedder (BM25-only).
ALTER TABLE kb_chunks ADD COLUMN embedding vector(384);

CREATE INDEX kb_chunks_embedding_hnsw ON kb_chunks USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

-- The chunks each answer drew on, shown to the visitor as sources and to admins in the transcript.
ALTER TABLE chat_turns ADD COLUMN citations jsonb NOT NULL DEFAULT '[]'::jsonb;
