-- Task completion approval (2026-12-12, Ali): the assignee no
-- longer closes a task directly. They request completion
-- (status 'pending_review'); the task source verifies and either
-- approves (status 'done') or rejects (back to 'pending').
-- status is free TEXT, so only the review timestamps are new.
ALTER TABLE room_tasks ADD COLUMN review_requested_at INTEGER;
ALTER TABLE room_tasks ADD COLUMN reviewed_at INTEGER;
