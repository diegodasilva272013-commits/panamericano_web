-- QA only: no network calls or actual scheduled jobs.
create schema net;
create table net.qa_http_calls(id bigserial primary key,url text,body jsonb,headers jsonb,timeout_milliseconds integer);
create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds integer) returns bigint
language sql as $$ insert into net.qa_http_calls(url,body,headers,timeout_milliseconds) values($1,$2,$3,$4) returning id $$;
create schema cron;
create table cron.qa_jobs(jobname text primary key,schedule text,command text);
create function cron.schedule(jobname text,schedule text,command text) returns bigint
language sql as $$ insert into cron.qa_jobs values($1,$2,$3) on conflict(jobname) do update set schedule=excluded.schedule,command=excluded.command returning 1::bigint $$;
