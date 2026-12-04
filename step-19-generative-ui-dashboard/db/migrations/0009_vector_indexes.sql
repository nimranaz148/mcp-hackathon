-- 0009_vector_indexes.sql : HNSW indexes for nearest-neighbour search.
--
-- At this bootcamp's size (tens of passages per company) Postgres scans the whole
-- table and an index does nothing: run
--   explain analyze select ... order by embedding <=> $1::vector limit 3;
-- and you will see a Seq Scan, which is correct and fast. The index starts to
-- matter around tens of thousands of passages, where an exact scan gets slow.
-- HNSW trades a little exactness for speed, which is why it is added here, early,
-- so the habit (check EXPLAIN, then index) is in place before the table is large.
--
-- The index covers all companies; row-level security still filters every row it
-- returns, so it cannot leak across companies.
--
-- vector_cosine_ops matches the `<=>` operator the search uses.

create index if not exists policy_passages_embedding_hnsw
  on sales.policy_passages using hnsw (embedding vector_cosine_ops);

create index if not exists products_description_embedding_hnsw
  on sales.products using hnsw (description_embedding vector_cosine_ops);
