-- Layer 6: answer runs. Widens kind and status to the answers of POST /v1/documents/:id/ask and adds what a chat leaves
-- behind: its tokens, times and checks, and never any text. Every new column is NULL on a retrieval run, so the rows already
-- stored stay as they are. No new GRANT: the table's SELECT and INSERT cover the new columns, and the REVOKE of 009 keeps the
-- API insert-only.
ALTER TABLE runs
    DROP CONSTRAINT runs_kind_check,
    DROP CONSTRAINT runs_status_check;

ALTER TABLE runs
    -- the tokens of the prompt as estimated before the chat, then as the model counted them (prompt_eval_count, eval_count)
    ADD COLUMN chat_prompt_estimate integer CHECK (chat_prompt_estimate >= 0),
    ADD COLUMN chat_prompt_tokens integer CHECK (chat_prompt_tokens >= 0),
    ADD COLUMN chat_eval_tokens integer CHECK (chat_eval_tokens >= 0),
    -- milliseconds, two decimals: the chat as the API measured it, and the model server's own times of it
    ADD COLUMN chat_ms double precision CHECK (chat_ms BETWEEN 0 AND 3600000),
    ADD COLUMN chat_load_ms double precision CHECK (chat_load_ms BETWEEN 0 AND 3600000),
    ADD COLUMN chat_prompt_ms double precision CHECK (chat_prompt_ms BETWEEN 0 AND 3600000),
    ADD COLUMN chat_eval_ms double precision CHECK (chat_eval_ms BETWEEN 0 AND 3600000),
    -- why the model stopped
    ADD COLUMN chat_finish text CHECK (chat_finish IN ('stop', 'length')),
    -- the length of the answer returned, and the invisible characters kept out of the prompt
    ADD COLUMN answer_characters integer CHECK (answer_characters >= 0),
    ADD COLUMN filtered_characters integer CHECK (filtered_characters >= 0),
    -- the ids the answer cites among the fragments sent, such as ["F1"]
    ADD COLUMN citations jsonb CHECK (jsonb_typeof(citations) = 'array'),
    ADD COLUMN citations_valid boolean,
    -- why a structured reply was not used
    ADD COLUMN structured_failure text CHECK (structured_failure IN ('invalid_json', 'invalid_shape', 'empty_answer', 'invalid_citations')),
    ADD CONSTRAINT runs_kind_check CHECK (kind IN ('retrieval', 'answer')),
    ADD CONSTRAINT runs_status_check CHECK (
        (kind = 'retrieval' AND status IN ('matched', 'no_match'))
        OR (kind = 'answer' AND status IN ('answered', 'insufficient_evidence', 'no_match'))
    ),
    -- Which columns a run of each kind and status holds. A CHECK lets NULL through, so no branch here can give NULL: each
    -- one is made of ?, num_nulls, num_nonnulls, IS NULL and comparisons of columns that are never NULL, or has a COALESCE.
    ADD CONSTRAINT runs_answer_columns_check CHECK (
        CASE kind
            WHEN 'retrieval' THEN
                NOT configuration ? 'fixed'
                AND num_nonnulls(
                    chat_prompt_estimate, chat_prompt_tokens, chat_eval_tokens, chat_ms, chat_load_ms, chat_prompt_ms, chat_eval_ms,
                    chat_finish, answer_characters, filtered_characters, citations, citations_valid, structured_failure
                ) = 0
            WHEN 'answer' THEN
                configuration ? 'fixed'
                AND CASE
                    -- the model was not asked: an empty list of citations and nothing of a chat
                    WHEN status = 'no_match' THEN
                        COALESCE(citations = '[]'::jsonb, false)
                        AND num_nonnulls(
                            chat_prompt_estimate, chat_prompt_tokens, chat_eval_tokens, chat_ms, chat_load_ms, chat_prompt_ms,
                            chat_eval_ms, chat_finish, answer_characters, filtered_characters, citations_valid, structured_failure
                        ) = 0
                    ELSE
                        num_nulls(
                            chat_prompt_estimate, chat_prompt_tokens, chat_eval_tokens, chat_ms, chat_load_ms, chat_prompt_ms,
                            chat_eval_ms, chat_finish, answer_characters, filtered_characters, citations
                        ) = 0
                        AND (citations_valid IS NOT NULL) = (status = 'answered')
                        AND (
                            structured_failure IS NULL
                            OR (status = 'insufficient_evidence' AND COALESCE(configuration -> 'settings' ->> 'answerMode' = 'structured', false))
                        )
                END
            ELSE false
        END
    );
