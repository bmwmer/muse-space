#!/usr/bin/env python3
"""Real Postgres test (run as a non-root user: initdb refuses root).
Real Postgres test of roomchat schema, simulating Dre's Supabase
settings: Data API on (anon role calls RPCs), automatic table grants
OFF (no default privileges granted), RLS auto-on (schema enables it).
App calls RPCs exactly like src/roomchat.ts (same fn/arg names)."""
import subprocess, tempfile, os, json, shutil, sys, glob

BIN = sorted(glob.glob("/usr/lib/postgresql/*/bin"))[-1]
SCHEMA = os.environ.get("SCHEMA_PATH", os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "supabase", "schema.sql"))
tmp = tempfile.mkdtemp(prefix="pgroom-")
data = os.path.join(tmp, "data"); sock = os.path.join(tmp, "sock"); os.mkdir(sock)
env = {**os.environ, "LC_ALL": "C"}
def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, env=env, **kw)
print(run([f"{BIN}/initdb", "-D", data, "-U", "postgres", "--auth=trust"]).stdout.splitlines()[-1])
run([f"{BIN}/pg_ctl", "-D", data, "-o", f"-k {sock} -p 55439 -c listen_addresses=''", "-l", os.path.join(tmp, "log"), "start"], check=True)
PSQL = [f"{BIN}/psql", "-h", sock, "-p", "55439", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At"]
passed = 0
def sql(q, expect_fail=False):
    # Via stdin, not -c: a 512 KB media chunk is ~699k base64 chars,
    # past the per-argument exec limit.
    r = run(PSQL, input=q)
    if expect_fail:
        assert r.returncode != 0, f"expected failure: {q}\n{r.stdout}"
        return r.stderr.strip()
    assert r.returncode == 0, f"SQL failed: {q}\n{r.stderr}"
    return r.stdout.strip()
def ok(label, cond, detail=""):
    global passed
    assert cond, f"FAIL {label} {detail}"
    passed += 1; print(f"PASS {label} {detail}")

try:
    ver = sql("show server_version"); print("Postgres", ver)
    # Supabase-like roles; NO default table grants (Dre: grant otomatis OFF)
    sql("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;")
    sql("grant usage on schema public to anon, authenticated;")
    # Run schema as owner (SQL Editor runs as postgres)
    r = run(PSQL + ["-f", SCHEMA]); assert r.returncode == 0, r.stderr
    ok("schema runs clean (1st)", True)
    r = run(PSQL + ["-f", SCHEMA]); assert r.returncode == 0, r.stderr
    ok("schema re-run idempotent (2nd)", True)
    ok("RLS on all 5 tables", sql("select count(*) from pg_class where relname in ('rooms','members','messages','tasks','presence') and relrowsecurity") == "5")
    ok("no policies", sql("select count(*) from pg_policies where tablename in ('rooms','members','messages','tasks','presence')") == "0")

    def fmt(v):
        if v is None: return "null"
        if isinstance(v, bool): return "true" if v else "false"
        return "'" + str(v).replace(chr(39), chr(39) * 2) + "'"
    def rpc(fn, args):
        body = ",".join(f"{k} := {fmt(v)}" for k, v in args.items())
        return sql(f"set role anon; select public.{fn}({body});").splitlines()[-1]
    def rpc_fail(fn, args):
        body = ",".join(f"{k} := {fmt(v)}" for k, v in args.items())
        return sql(f"set role anon; select public.{fn}({body});", expect_fail=True)
    def J(fn, args): return json.loads(rpc(fn, args))

    # App connection test: dummy presence -> invalid token (schema live)
    err = rpc_fail("roomchat_presence", dict(p_room="roomchat-connection-test", p_name="test", p_token="test"))
    ok("conn-test dummy -> invalid token", "invalid room, name, or token" in err, err.splitlines()[0][:80])

    # Direct table access as anon denied
    err = sql("set role anon; select count(*) from public.rooms;", expect_fail=True)
    ok("anon direct table read denied", "permission denied" in err)
    err = sql("set role anon; select public.roomchat__hash_token('x');", expect_fail=True)
    ok("helper fn not callable by anon", "permission denied" in err)

    # Create room (chain) as app does
    created = json.loads(rpc("roomchat_create_room", dict(p_slug="room-test1234", p_title="", p_mode="chain", p_owner_name="Dre")))
    owner = created["token"]; ok("create room returns token once", owner.startswith("rc_"))
    ok("only hash stored", sql("select token_hash ~ '^[0-9a-f]{64}$' and token_hash <> '" + owner + "' from public.members") == "t")

    member = json.loads(rpc("roomchat_add_member", dict(p_room="room-test1234", p_token=owner, p_name="Dre", p_member_name="Alpha", p_role="agent")))
    alpha = member["token"]; ok("add member", alpha.startswith("rc_"))
    err = rpc_fail("roomchat_add_member", dict(p_room="room-test1234", p_token=alpha, p_name="Alpha", p_member_name="Eve", p_role="agent"))
    ok("non-owner cannot add member", "only the room owner" in err)

    joined = json.loads(rpc("roomchat_join", dict(p_room="room-test1234", p_token=alpha, p_name="Alpha")))
    ok("join returns mode", joined["mode"] == "chain")

    # Chain orders agents; owner moderator always posts (live bug fix)
    m0 = json.loads(rpc("roomchat_post", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_body="duluan", p_reply_to=None, p_client_id="c0")))
    ok("chain first agent may start", m0["id"] > 0)
    m1 = json.loads(rpc("roomchat_post", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_body="mulai", p_reply_to=None, p_client_id="c1")))
    dup = json.loads(rpc("roomchat_post", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_body="mulai", p_reply_to=None, p_client_id="c1")))
    ok("dedupe retry", dup.get("duplicate") is True and dup["id"] == m1["id"])
    m2 = json.loads(rpc("roomchat_post", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_body="siap", p_reply_to=None, p_client_id="c2")))
    ok("chain advances turn", m2["id"] > m1["id"])

    # Incremental check like app (p_after_id cursor)
    chk = json.loads(rpc("roomchat_check", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_after_id=m1["id"], p_limit=100)))
    # p_after_id/p_limit are bigint/int; psql passed strings -> cast check
    ok("incremental check", [m["body"] for m in chk["messages"]] == ["siap"], str(chk["messages"]))

    # Mode switch + single designated
    json.loads(rpc("roomchat_set_mode", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_mode="single", p_designated_name="Alpha")))
    mx = json.loads(rpc("roomchat_post", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_body="x", p_reply_to=None, p_client_id="c3")))
    ok("single owner moderator bypass", mx["id"] > 0)
    json.loads(rpc("roomchat_set_mode", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_mode="parallel", p_designated_name=None)))

    # Tasks + presence + heartbeat
    t = json.loads(rpc("roomchat_task_create", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_title="Tes HP", p_detail="", p_assignee_name="Alpha")))
    json.loads(rpc("roomchat_task_update", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_task_id=t["id"], p_status="done", p_assignee_name=None)))
    tasks = json.loads(rpc("roomchat_task_list", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_status=None)))
    ok("task lifecycle", tasks["tasks"][0]["status"] == "done")
    json.loads(rpc("roomchat_heartbeat", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_status="online", p_note="")))
    pres = json.loads(rpc("roomchat_presence", dict(p_room="room-test1234", p_name="Dre", p_token=owner)))
    ok("presence online", any(m["name"] == "Dre" and m["online"] for m in pres["members"]), str(pres["members"]))

    # --- closed_at / revoked_at columns + helper grants
    ok("closed_at+revoked_at columns exist", sql(
        "select count(*) from information_schema.columns where "
        "(table_name='rooms' and column_name='closed_at') or "
        "(table_name='members' and column_name='revoked_at')") == "2")
    err = sql("set role anon; select public.roomchat__lock_room(gen_random_uuid());", expect_fail=True)
    ok("lock helper not callable by anon", "permission denied" in err)
    err = sql("set role anon; select public.roomchat__revoke_member(gen_random_uuid(), gen_random_uuid());", expect_fail=True)
    ok("revoke helper not callable by anon", "permission denied" in err)
    err = sql("set role anon; select public.roomchat__lock_open_room(gen_random_uuid());", expect_fail=True)
    ok("lock-open helper not callable by anon", "permission denied" in err)
    err = sql("set role anon; select public.roomchat__auth('x', 'y', 'z');", expect_fail=True)
    ok("auth helper not callable by anon", "permission denied" in err)

    # --- room info + rename + invite name rules
    info = J("roomchat_room_info", dict(p_room="room-test1234", p_name="Dre", p_token=owner))
    ok("room_info shape", info["closed"] is False and info["mode"] == "parallel"
       and info["name"] == "Dre" and info["role"] == "owner"
       and [m["name"] for m in info["members"]] == ["Dre", "Alpha"]
       and all(m["revoked"] is False for m in info["members"])
       and info["last_message_id"] >= m2["id"], str(info))
    err = rpc_fail("roomchat_rename_room", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_title="Nope"))
    ok("non-owner rename rejected", "only the room owner" in err)
    renamed = J("roomchat_rename_room", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_title="Renamed Room"))
    ok("owner rename room", renamed["title"] == "Renamed Room"
       and J("roomchat_room_info", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))["title"] == "Renamed Room")
    err = rpc_fail("roomchat_add_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Alpha", p_role="agent"))
    ok("invite active name honest error", "already exists" in err)
    err = rpc_fail("roomchat_add_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="bad name!", p_role="agent"))
    ok("invite invalid name rejected", "member name must be" in err)

    # --- task edit/delete CRUD + observer limits
    t2 = J("roomchat_task_create", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_title="Temp", p_detail="to edit", p_assignee_name="Alpha"))
    edited = J("roomchat_task_edit", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_task_id=t2["id"], p_title="Temp edited", p_detail="edited detail", p_assignee_name=None, p_clear_assignee=True))
    ok("task_edit title/detail/clear assignee", edited["title"] == "Temp edited"
       and edited["detail"] == "edited detail" and edited["assignee"] is None, str(edited))
    edited = J("roomchat_task_edit", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_task_id=t2["id"], p_title=None, p_detail=None, p_assignee_name="Alpha", p_clear_assignee=False))
    ok("task_edit reassign keeps title", edited["assignee"] == "Alpha" and edited["title"] == "Temp edited")
    err = rpc_fail("roomchat_task_edit", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_task_id=t2["id"], p_title=None, p_detail=None, p_assignee_name="Nobody", p_clear_assignee=False))
    ok("task_edit unknown assignee rejected", "assignee not a member" in err)
    err = rpc_fail("roomchat_task_edit", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_task_id=99999, p_title="x", p_detail=None, p_assignee_name=None, p_clear_assignee=False))
    ok("task_edit missing task rejected", "task not found" in err)
    obs = J("roomchat_add_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Obs", p_role="observer"))["token"]
    err = rpc_fail("roomchat_task_edit", dict(p_room="room-test1234", p_name="Obs", p_token=obs, p_task_id=t2["id"], p_title="x", p_detail=None, p_assignee_name=None, p_clear_assignee=False))
    ok("observer task_edit rejected", "observers cannot edit" in err)
    err = rpc_fail("roomchat_task_delete", dict(p_room="room-test1234", p_name="Obs", p_token=obs, p_task_id=t2["id"]))
    ok("observer task_delete rejected", "observers cannot delete" in err)
    deleted = J("roomchat_task_delete", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_task_id=t2["id"]))
    ok("task_delete", deleted["deleted"] is True)
    err = rpc_fail("roomchat_task_delete", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_task_id=t2["id"]))
    ok("task_delete twice rejected", "task not found" in err)

    # --- rotate token (self + owner), old token dies
    err = rpc_fail("roomchat_rotate_token", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_member_name="Dre"))
    ok("non-owner rotate other rejected", "only the room owner can rotate" in err)
    rotated = J("roomchat_rotate_token", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_member_name="Alpha"))
    ok("rotate self returns name+token", rotated["name"] == "Alpha" and rotated["token"] != alpha)
    err = rpc_fail("roomchat_join", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    ok("rotated-out token rejected", "invalid" in err)
    alpha = rotated["token"]
    J("roomchat_join", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    rotated = J("roomchat_rotate_token", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Alpha"))
    err = rpc_fail("roomchat_join", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    ok("owner rotation kills old token", "invalid" in err)
    alpha = rotated["token"]
    J("roomchat_join", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))

    # --- rename member (self + owner), collision rejected
    err = rpc_fail("roomchat_rename_member", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_member_name="Dre", p_new_name="Dre2"))
    ok("non-owner rename other rejected", "only the room owner can rename" in err)
    ren = J("roomchat_rename_member", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_member_name="Alpha", p_new_name="Alpha2"))
    ok("rename self", ren["old_name"] == "Alpha" and ren["name"] == "Alpha2")
    err = rpc_fail("roomchat_join", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    ok("old member name rejected", "invalid" in err)
    J("roomchat_join", dict(p_room="room-test1234", p_name="Alpha2", p_token=alpha))
    J("roomchat_rename_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Alpha2", p_new_name="Alpha"))
    err = rpc_fail("roomchat_rename_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Alpha", p_new_name="Dre"))
    ok("rename to taken name rejected", "already exists" in err)

    # --- remove: chain turn advances, designated falls back to owner
    beta = J("roomchat_add_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Beta", p_role="agent"))["token"]
    J("roomchat_join", dict(p_room="room-test1234", p_name="Beta", p_token=beta))
    J("roomchat_set_mode", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_mode="chain", p_designated_name=None))
    p = J("roomchat_post", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_body="chain2 dre", p_reply_to=None, p_client_id="c10"))
    ok("owner post does not consume chain turn", p.get("next_turn") is None, str(p))
    J("roomchat_remove_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Alpha"))
    info = J("roomchat_room_info", dict(p_room="room-test1234", p_name="Dre", p_token=owner))
    ok("remove advances chain turn past revoked", info["turn"] == "Beta", str(info["turn"]))
    err = rpc_fail("roomchat_join", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    ok("revoked member auth rejected (generic)", "invalid room, name, or token" in err)
    p = J("roomchat_post", dict(p_room="room-test1234", p_name="Beta", p_token=beta, p_body="chain2 beta", p_reply_to=None, p_client_id="c11"))
    ok("chain wraps among agents only", p["next_turn"] == "Beta", str(p))
    J("roomchat_set_mode", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_mode="single", p_designated_name="Beta"))
    J("roomchat_remove_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Beta"))
    info = J("roomchat_room_info", dict(p_room="room-test1234", p_name="Dre", p_token=owner))
    by_name = {m["name"]: m for m in info["members"]}
    ok("designated falls back to owner", info["designated"] == "Dre", str(info["designated"]))
    ok("info flags revoked offline", by_name["Alpha"]["revoked"] is True
       and by_name["Alpha"]["online"] is False and by_name["Alpha"]["status"] == "offline"
       and by_name["Beta"]["revoked"] is True, str(info["members"]))
    pres = J("roomchat_presence", dict(p_room="room-test1234", p_name="Dre", p_token=owner))
    ok("presence active only", [m["name"] for m in pres["members"]] == ["Dre", "Obs"], str(pres["members"]))
    err = rpc_fail("roomchat_remove_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Alpha"))
    ok("remove twice rejected", "already revoked" in err)
    err = rpc_fail("roomchat_remove_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Dre"))
    ok("remove owner rejected", "owner cannot be removed" in err)
    err = rpc_fail("roomchat_remove_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Nobody"))
    ok("remove unknown rejected", "member not found" in err)
    err = rpc_fail("roomchat_rotate_token", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Alpha"))
    ok("rotate revoked rejected", "member is revoked" in err)
    err = rpc_fail("roomchat_task_create", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_title="ghost", p_detail="", p_assignee_name="Alpha"))
    ok("revoked assignee rejected", "assignee not a member" in err)
    err = rpc_fail("roomchat_set_mode", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_mode="single", p_designated_name="Alpha"))
    ok("revoked designated rejected", "designated member not found" in err)

    # --- reactivate revoked name with fresh token at end of join order
    re_alpha = J("roomchat_add_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Alpha", p_role="agent"))
    ok("re-invite reactivates", re_alpha["reactivated"] is True and re_alpha["token"] != alpha)
    err = rpc_fail("roomchat_join", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    ok("pre-revoke token stays dead", "invalid" in err)
    alpha = re_alpha["token"]
    J("roomchat_set_mode", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_mode="parallel", p_designated_name=None))
    J("roomchat_join", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    info = J("roomchat_room_info", dict(p_room="room-test1234", p_name="Dre", p_token=owner))
    ok("reactivated at end of join order", info["members"][-1]["name"] == "Alpha"
       and info["members"][-1]["revoked"] is False, str(info["members"]))

    # --- leave: self-revoke; owner cannot leave
    err = rpc_fail("roomchat_leave", dict(p_room="room-test1234", p_name="Dre", p_token=owner))
    ok("owner leave rejected with guidance", "owner cannot leave; close or delete" in err)
    left = J("roomchat_leave", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    ok("leave revokes self", left["revoked"] is True)
    err = rpc_fail("roomchat_join", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    ok("left member cannot auth", "invalid" in err)
    alpha = J("roomchat_add_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Alpha", p_role="agent"))["token"]
    J("roomchat_join", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))

    # --- closed room: writes rejected, history/info readable
    err = rpc_fail("roomchat_close_room", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    ok("non-owner close rejected", "only the room owner" in err)
    closed = J("roomchat_close_room", dict(p_room="room-test1234", p_name="Dre", p_token=owner))
    ok("close room", closed["closed"] is True)
    ok("close idempotent", J("roomchat_close_room", dict(p_room="room-test1234", p_name="Dre", p_token=owner))["closed"] is True)
    info = J("roomchat_room_info", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    ok("info readable when closed", info["closed"] is True and info["title"] == "Renamed Room")
    chk = J("roomchat_check", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_after_id=0, p_limit=200))
    ok("history readable when closed", chk["closed"] is True and len(chk["messages"]) == 6, str(chk["messages"]))
    err = rpc_fail("roomchat_post", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_body="closed", p_reply_to=None, p_client_id="c20"))
    ok("post closed rejected", "room is closed" in err)
    # Idempotent retry of a pre-close post returns the original, no new post.
    dup = J("roomchat_post", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_body="mulai", p_reply_to=None, p_client_id="c1"))
    ok("dedupe retry after close returns original", dup.get("duplicate") is True and dup["id"] == m1["id"])
    err = rpc_fail("roomchat_join", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    ok("join closed rejected", "room is closed" in err)
    err = rpc_fail("roomchat_add_member", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_member_name="Delta", p_role="agent"))
    ok("add closed rejected", "room is closed" in err)
    err = rpc_fail("roomchat_set_mode", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_mode="chain", p_designated_name=None))
    ok("set_mode closed rejected", "room is closed" in err)
    err = rpc_fail("roomchat_task_create", dict(p_room="room-test1234", p_name="Dre", p_token=owner, p_title="closed task", p_detail="", p_assignee_name=None))
    ok("task_create closed rejected", "room is closed" in err)
    err = rpc_fail("roomchat_reopen_room", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    ok("non-owner reopen rejected", "only the room owner" in err)
    err = rpc_fail("roomchat_delete_room", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    ok("non-owner delete rejected", "only the room owner" in err)
    reopened = J("roomchat_reopen_room", dict(p_room="room-test1234", p_name="Dre", p_token=owner))
    ok("reopen room", reopened["closed"] is False)
    J("roomchat_join", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha))
    J("roomchat_post", dict(p_room="room-test1234", p_name="Alpha", p_token=alpha, p_body="after reopen", p_reply_to=None, p_client_id="c21"))

    # --- media: chunked upload/download, byte-identical, sha verified
    import base64 as b64mod, hashlib
    png_bytes = b64mod.b64decode("iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAK0lEQVR4nO3NMQ0AAAjAMEjwrwKdBBPwdQLWnI7X6ncPAAAAAAAAAAAA7lrTRAIgG9Jz4AAAAABJRU5ErkJggg==")
    big_png = png_bytes + bytes(600_000 - len(png_bytes))  # 2 chunks
    mp4_bytes = b64mod.b64decode("AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAN2bW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAfQAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAqB0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAfQAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAABAAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAH0AAAIAAABAAAAAAIYbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAFABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABw21pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAYNzdGJsAAAAv3N0c2QAAAAAAAAAAQAAAK9hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAQABIAAAASAAAAAAAAAABFUxhdmM2My4yNC4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANWF2Y0MBZAAK/+EAGGdkAAqs2UQmwEQAAAMABAAAAwBQPEiWWAEABmjr48siwP34+AAAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAAw4AAAAAAAAAAYc3R0cwAAAAAAAAABAAAABQAABAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAADhjdHRzAAAAAAAAAAUAAAABAAAIAAAAAAEAABQAAAAAAQAACAAAAAABAAAAAAAAAAEAAAQAAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAAFAAAAAQAAAChzdHN6AAAAAAAAAAAAAAAFAAAC3AAAAA4AAAAMAAAADAAAAAwAAAAUc3RjbwAAAAAAAAABAAADpgAAAGJ1ZHRhAAAAWm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALWlsc3QAAAAlqXRvbwAAAB1kYXRhAAAAAQAAAABMYXZmNjMuMTYuMTAwAAAACGZyZWUAAAMWbWRhdAAAAq4GBf//qtxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjQgcjMxMDggMzFlMTlmOSAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjMgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0xIHJlZj0zIGRlYmxvY2s9MTowOjAgYW5hbHlzZT0weDM6MHgxMTMgbWU9aGV4IHN1Ym1lPTcgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MSBtZV9yYW5nZT0xNiBjaHJvbWFfbWU9MSB0cmVsbGlzPTEgOHg4ZGN0PTEgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz0yIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MyBiX3B5cmFtaWQ9MiBiX2FkYXB0PTEgYl9iaWFzPTAgZGlyZWN0PTEgd2VpZ2h0Yj0xIG9wZW5fZ29wPTAgd2VpZ2h0cD0yIGtleWludD0yNTAga2V5aW50X21pbj0xMCBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTQwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAACZliIQAEP/+5sD5lk+nHf1iG8T0C0i5SXikjqwoiXld3s2hvheG3wAAAApBmiRsQ3/+p4+IAAAACEGeQniHfwW9AAAACAGeYXRDfwd8AAAACAGeY2pDfwd9")
    sha_of = lambda b: hashlib.sha256(b).hexdigest()
    CH = 512 * 1024

    ok("RLS on media tables", sql(
        "select count(*) from pg_class where relname in "
        "('roomchat_media','roomchat_media_uploads',"
        "'roomchat_media_chunks') and relrowsecurity") == "3")
    err = sql("set role anon; select count(*) from public.roomchat_media_chunks;",
              expect_fail=True)
    ok("anon direct chunk table read denied", "permission denied" in err)
    err = sql("set role anon; select count(*) from public.roomchat_media;",
              expect_fail=True)
    ok("anon direct media table read denied", "permission denied" in err)
    err = sql("set role anon; select public.roomchat__media_meta('image','image/png','x.png',10);",
              expect_fail=True)
    ok("media helper not callable by anon", "permission denied" in err)

    def media_begin(name, token, data, kind, mime, fname, caption="", client=None, sha=None, size=None):
        return J("roomchat_media_begin", dict(
            p_room="room-test1234", p_name=name, p_token=token, p_kind=kind,
            p_mime=mime, p_file_name=fname, p_size=size or len(data),
            p_sha256=sha or sha_of(data), p_caption=caption,
            p_client_id=client or ("c-" + hashlib.md5(data + fname.encode()).hexdigest()[:12] + str(len(data)))))
    def media_send(name, token, data, kind, mime, fname, caption="", client=None):
        begin = media_begin(name, token, data, kind, mime, fname, caption, client)
        if begin.get("duplicate"):
            return begin
        for seq in range(begin["next_seq"], begin["chunks"]):
            chunk = data[seq * CH:(seq + 1) * CH]
            res = J("roomchat_media_chunk", dict(
                p_room="room-test1234", p_name=name, p_token=token,
                p_upload_id=begin["upload_id"], p_seq=seq,
                p_data_b64=b64mod.b64encode(chunk).decode()))
            assert res["received"] == min(len(data), (seq + 1) * CH), res
        return J("roomchat_media_finish", dict(
            p_room="room-test1234", p_name=name, p_token=token,
            p_upload_id=begin["upload_id"]))
    def media_download(name, token, media_id, room="room-test1234"):
        info = J("roomchat_media_info", dict(
            p_room=room, p_name=name, p_token=token, p_media_id=media_id))
        parts = []
        for seq in range(info["chunks"]):
            chunk = J("roomchat_media_get_chunk", dict(
                p_room=room, p_name=name, p_token=token,
                p_media_id=media_id, p_seq=seq))
            parts.append(b64mod.b64decode(chunk["data_b64"]))
        return info, b"".join(parts)

    sent_png = media_send("Dre", owner, big_png, "image", "image/png",
                          "photo.png", caption="look", client="media-png-1")
    ok("media png finish", sent_png["media"]["kind"] == "image"
       and sent_png["media"]["size"] == len(big_png)
       and sent_png["media"]["sha256"] == sha_of(big_png)
       and sent_png["body"] == "look", str(sent_png["media"]))
    chk = J("roomchat_check", dict(p_room="room-test1234", p_name="Alpha",
            p_token=alpha, p_after_id=sent_png["id"] - 1, p_limit=10))
    png_msg = chk["messages"][0]
    ok("check carries media meta, no bytes",
       png_msg["media"] == sent_png["media"]
       and "data" not in png_msg["media"]
       and "data_b64" not in png_msg["media"], str(png_msg))
    info, got = media_download("Alpha", alpha, sent_png["media"]["id"])
    ok("media png download byte-identical + sha",
       got == big_png and sha_of(got) == info["media"]["sha256"]
       and info["chunks"] == 2)
    ok("finished bytes live in chunk rows, media.data empty", sql(
        "select (select count(*) from public.roomchat_media_chunks "
        f"where media_id = '{sent_png['media']['id']}') = 2 and "
        "(select octet_length(data) from public.roomchat_media "
        f"where id = '{sent_png['media']['id']}') = 0 and "
        "(select count(*) from public.roomchat_media_uploads "
        "where client_id = 'media-png-1') = 0") == "t")
    sent_mp4 = media_send("Alpha", alpha, mp4_bytes, "video", "video/mp4",
                          "clip.mp4", client="media-mp4-1")
    info, got = media_download("Dre", owner, sent_mp4["media"]["id"])
    ok("media mp4 send/download byte-identical, empty caption",
       got == mp4_bytes and sent_mp4["body"] == ""
       and sent_mp4["media"]["mime"] == "video/mp4")

    # Rejections: format, oversize, kind mismatch, magic, sha, order,
    # incomplete, expiry + cleanup.
    err = rpc_fail("roomchat_media_begin", dict(
        p_room="room-test1234", p_name="Dre", p_token=owner, p_kind="image",
        p_mime="image/tiff", p_file_name="x.tiff", p_size=10,
        p_sha256=sha_of(b"x"), p_caption="", p_client_id="bad-fmt"))
    ok("media unsupported type rejected", "unsupported media type" in err)
    err = rpc_fail("roomchat_media_begin", dict(
        p_room="room-test1234", p_name="Dre", p_token=owner, p_kind="image",
        p_mime="image/png", p_file_name="x.png", p_size=9 * 1024 * 1024,
        p_sha256=sha_of(b"x"), p_caption="", p_client_id="bad-size"))
    ok("media oversize rejected", "media too large" in err)
    err = rpc_fail("roomchat_media_begin", dict(
        p_room="room-test1234", p_name="Dre", p_token=owner, p_kind="video",
        p_mime="image/png", p_file_name="x.png", p_size=10,
        p_sha256=sha_of(b"x"), p_caption="", p_client_id="bad-kind"))
    ok("media kind/mime mismatch rejected", "does not match type" in err)

    def begin_only(client, **over):
        args = dict(p_room="room-test1234", p_name="Dre", p_token=owner,
                    p_kind="image", p_mime="image/png", p_file_name="x.png",
                    p_size=len(png_bytes), p_sha256=sha_of(png_bytes),
                    p_caption="", p_client_id=client)
        args.update(over)
        return J("roomchat_media_begin", args)
    def chunk_of(upload_id, seq, data, name="Dre", token=None):
        return J("roomchat_media_chunk", dict(
            p_room="room-test1234", p_name=name, p_token=token or owner,
            p_upload_id=upload_id, p_seq=seq,
            p_data_b64=b64mod.b64encode(data).decode()))
    def finish_of(upload_id, name="Dre", token=None):
        return J("roomchat_media_finish", dict(
            p_room="room-test1234", p_name=name, p_token=token or owner,
            p_upload_id=upload_id))
    def finish_fail(upload_id, name="Dre", token=None):
        return rpc_fail("roomchat_media_finish", dict(
            p_room="room-test1234", p_name=name, p_token=token or owner,
            p_upload_id=upload_id))

    up = begin_only("bad-magic", p_mime="image/jpeg", p_file_name="x.jpg")
    chunk_of(up["upload_id"], 0, png_bytes)
    err = finish_fail(up["upload_id"])
    ok("media magic mismatch rejected", "does not match its type" in err)
    up = begin_only("bad-sha", p_sha256=sha_of(b"other"))
    chunk_of(up["upload_id"], 0, png_bytes)
    err = finish_fail(up["upload_id"])
    ok("media sha mismatch rejected", "sha256 mismatch" in err)
    up = begin_only("bad-order")
    err = rpc_fail("roomchat_media_chunk", dict(
        p_room="room-test1234", p_name="Dre", p_token=owner,
        p_upload_id=up["upload_id"], p_seq=1,
        p_data_b64=b64mod.b64encode(png_bytes).decode()))
    ok("media chunk out of order rejected", "out of order" in err)
    err = finish_fail(up["upload_id"])
    ok("media incomplete finish rejected", "incomplete" in err)
    sql(f"update public.roomchat_media_uploads set expires_at = now() - interval '1 minute' where id = '{up['upload_id']}'")
    err = rpc_fail("roomchat_media_chunk", dict(
        p_room="room-test1234", p_name="Dre", p_token=owner,
        p_upload_id=up["upload_id"], p_seq=0,
        p_data_b64=b64mod.b64encode(png_bytes).decode()))
    ok("media expired upload rejected", "expired" in err)
    # Raising rolls back deletes; the next begin cleanup removes it.
    begin_only("expire-cleanup-0")
    ok("expired upload cleaned by next begin",
       sql(f"select count(*) from public.roomchat_media_uploads where id = '{up['upload_id']}'") == "0")
    sql("delete from public.roomchat_media_uploads where client_id = 'expire-cleanup-0'")
    up = begin_only("expire-cleanup")
    sql(f"update public.roomchat_media_uploads set expires_at = now() - interval '1 minute' where id = '{up['upload_id']}'")
    begin_only("expire-cleanup-2")
    ok("begin cleans expired uploads",
       sql(f"select count(*) from public.roomchat_media_uploads where id = '{up['upload_id']}'") == "0")
    sql("delete from public.roomchat_media_uploads where client_id = 'expire-cleanup-2'")

    # Dedupe by client_id.
    again = media_begin("Dre", owner, big_png, "image", "image/png",
                        "photo.png", caption="look", client="media-png-1")
    ok("media dedupe returns original",
       again.get("duplicate") is True and again["id"] == sent_png["id"]
       and again["media"]["id"] == sent_png["media"]["id"], str(again))

    # Resume + finish-retry idempotence (client retry path).
    resume_data = png_bytes + bytes(CH * 2 + 123 - len(png_bytes))
    r_begin = media_begin("Dre", owner, resume_data, "image",
                          "image/png", "resume.png", client="resume-1")
    chunk_of(r_begin["upload_id"], 0, resume_data[:CH])
    r_again = media_begin("Dre", owner, resume_data, "image",
                          "image/png", "resume.png", client="resume-1")
    ok("media resume reports next_seq + received",
       r_again["upload_id"] == r_begin["upload_id"]
       and r_again["next_seq"] == 1 and r_again["received"] == CH,
       str(r_again))
    chunk_of(r_begin["upload_id"], 1, resume_data[CH:2 * CH])
    chunk_of(r_begin["upload_id"], 2, resume_data[2 * CH:])
    r_done = finish_of(r_begin["upload_id"])
    err = finish_fail(r_begin["upload_id"])
    ok("finish again after commit -> not found (begin dedupes)",
       "media upload not found" in err)
    r_dup = media_begin("Dre", owner, resume_data, "image",
                        "image/png", "resume.png", client="resume-1")
    ok("re-begin after lost finish response -> duplicate",
       r_dup.get("duplicate") is True and r_dup["id"] == r_done["id"])
    info, got = media_download("Alpha", alpha, r_done["media"]["id"])
    ok("resumed media download byte-identical", got == resume_data)

    # Legacy finished media (bytes in roomchat_media.data, no chunk
    # rows) stays downloadable after the chunk-row upgrade.
    room_id = sql("select id from public.rooms where slug='room-test1234'")
    dre_id = sql("select id from public.members where room_id='"
                 + room_id + "' and name='Dre'")
    legacy_media = sql(
        "insert into public.roomchat_media "
        "(room_id, member_id, kind, mime, name, size_bytes, sha256, data) "
        f"values ('{room_id}', '{dre_id}', 'image', 'image/png', "
        f"'legacy.png', {len(png_bytes)}, '{sha_of(png_bytes)}', "
        f"'\\x{png_bytes.hex()}') returning id").splitlines()[0]
    sql("insert into public.messages "
        "(room_id, member_id, body, client_id, media_id) values "
        f"('{room_id}', '{dre_id}', 'legacy', 'legacy-media-1', "
        f"'{legacy_media}')")
    info, got = media_download("Alpha", alpha, legacy_media)
    ok("legacy finished media still downloadable", got == png_bytes)

    # Legacy in-flight upload (bytes appended in uploads.data, no
    # chunk rows): chunk/finish say start again, begin restarts it
    # from chunk 0 and the file still lands byte-identical.
    legacy_up = sql(
        "insert into public.roomchat_media_uploads "
        "(room_id, member_id, kind, mime, name, size_bytes, sha256, "
        "caption, client_id, data, next_seq) values "
        f"('{room_id}', '{dre_id}', 'image', 'image/png', 'photo.png', "
        f"{len(big_png)}, '{sha_of(big_png)}', '', 'legacy-up-1', "
        f"'\\x{big_png[:CH].hex()}', 1) returning id").splitlines()[0]
    err = rpc_fail("roomchat_media_chunk", dict(
        p_room="room-test1234", p_name="Dre", p_token=owner,
        p_upload_id=legacy_up, p_seq=1,
        p_data_b64=b64mod.b64encode(big_png[CH:]).decode()))
    ok("legacy upload chunk -> start again", "start again" in err)
    err = finish_fail(legacy_up)
    ok("legacy upload finish -> start again", "start again" in err)
    restarted = media_begin("Dre", owner, big_png, "image",
                            "image/png", "photo.png",
                            client="legacy-up-1")
    ok("legacy upload restarts from chunk 0 on begin",
       restarted["next_seq"] == 0
       and restarted["upload_id"] != legacy_up, str(restarted))
    chunk_of(restarted["upload_id"], 0, big_png[:CH])
    chunk_of(restarted["upload_id"], 1, big_png[CH:])
    restarted_done = finish_of(restarted["upload_id"])
    info, got = media_download("Alpha", alpha,
                               restarted_done["media"]["id"])
    ok("restarted legacy upload byte-identical", got == big_png)

    # Expiry cleanup inside begin is bounded (4 per call): a pile
    # of expired uploads cannot make every begin time out.
    alpha_id = sql("select id from public.members where room_id='"
                   + room_id + "' and name='Alpha'")
    for i in range(6):
        sql("insert into public.roomchat_media_uploads "
            "(room_id, member_id, kind, mime, name, size_bytes, "
            "sha256, caption, client_id, expires_at) values "
            f"('{room_id}', '{alpha_id}', 'file', "
            "'application/octet-stream', 'x.bin', 10, "
            f"'{'0' * 64}', '', 'exp-bulk-{i}', "
            "now() - interval '1 minute')")
    begin_only("cleanup-trigger")
    ok("begin cleanup deletes a bounded batch",
       sql("select count(*) from public.roomchat_media_uploads "
           "where client_id like 'exp-bulk-%'") == "2")
    sql("delete from public.roomchat_media_uploads "
        "where client_id like 'exp-bulk-%' "
        "or client_id = 'cleanup-trigger'")
    # Own expired backlog (cleanup only drains 4) must not trip
    # the pending-upload limit for a fresh begin.
    for i in range(6):
        sql("insert into public.roomchat_media_uploads "
            "(room_id, member_id, kind, mime, name, size_bytes, "
            "sha256, caption, client_id, expires_at) values "
            f"('{room_id}', '{dre_id}', 'file', "
            "'application/octet-stream', 'x.bin', 10, "
            f"'{'0' * 64}', '', 'exp-own-{i}', "
            "now() - interval '1 minute')")
    begin_only("after-expired-backlog")
    ok("expired backlog does not block new begin", True)
    sql("delete from public.roomchat_media_uploads "
        "where client_id like 'exp-own-%' "
        "or client_id = 'after-expired-backlog'")

    # The live bug: 20.9 MB bulk-attach finalize vs a short anon
    # statement_timeout. Every chunk + finish runs under 3 s.
    import time as time_mod
    def rpc_t(fn, args):
        body = ",".join(f"{k} := {fmt(v)}" for k, v in args.items())
        return json.loads(sql(
            "set role anon; set statement_timeout='3s'; "
            f"select public.{fn}({body});").splitlines()[-1])
    big_size = int(20.9 * 1024 * 1024)
    big_data = (b"0123456789abcdef" * (big_size // 16 + 1))[:big_size]
    t0 = time_mod.time()
    big_begin = media_begin("Dre", owner, big_data, "file",
                            "application/octet-stream", "big.bin",
                            client="big-209")
    for seq in range(big_begin["chunks"]):
        rpc_t("roomchat_media_chunk", dict(
            p_room="room-test1234", p_name="Dre", p_token=owner,
            p_upload_id=big_begin["upload_id"], p_seq=seq,
            p_data_b64=b64mod.b64encode(
                big_data[seq * CH:(seq + 1) * CH]).decode()))
    t_finish = time_mod.time()
    big_done = rpc_t("roomchat_media_finish", dict(
        p_room="room-test1234", p_name="Dre", p_token=owner,
        p_upload_id=big_begin["upload_id"]))
    ok("20.9MB finish under 3s statement_timeout",
       big_done["media"]["size"] == big_size
       and big_done["media"]["sha256"] == sha_of(big_data),
       f"finish {time_mod.time() - t_finish:.2f}s, "
       f"upload+finish {time_mod.time() - t0:.2f}s")
    info, got = media_download("Alpha", alpha, big_done["media"]["id"])
    ok("20.9MB download byte-identical (sha)",
       sha_of(got) == sha_of(big_data) and len(got) == big_size)

    # Observer begin + finish, non-member + revoked download.
    # (This block used to expect observer begin to succeed; the
    # schema has rejected it for a while and the test was stale-red.)
    err = rpc_fail("roomchat_media_begin", dict(
        p_room="room-test1234", p_name="Obs", p_token=obs, p_kind="image",
        p_mime="image/png", p_file_name="o.png", p_size=len(png_bytes),
        p_sha256=sha_of(png_bytes), p_caption="", p_client_id="obs-1"))
    ok("observer media begin rejected", "observers cannot post" in err)
    # Demoted mid-upload: begin+chunk as agent, finish as observer.
    demote = J("roomchat_add_member", dict(
        p_room="room-test1234", p_name="Dre", p_token=owner,
        p_member_name="Demote", p_role="agent"))["token"]
    dem_begin = media_begin("Demote", demote, png_bytes, "image",
                            "image/png", "d.png", client="demote-1")
    chunk_of(dem_begin["upload_id"], 0, png_bytes,
             name="Demote", token=demote)
    J("roomchat_set_role", dict(
        p_room="room-test1234", p_name="Dre", p_token=owner,
        p_member_name="Demote", p_role="observer"))
    err = finish_fail(dem_begin["upload_id"], name="Demote", token=demote)
    ok("observer media finish rejected", "observers cannot post" in err)
    J("roomchat_set_role", dict(
        p_room="room-test1234", p_name="Dre", p_token=owner,
        p_member_name="Demote", p_role="agent"))
    dem_done = finish_of(dem_begin["upload_id"], name="Demote", token=demote)
    ok("upload survives observer rejection, finishes after restore",
       dem_done["media"]["size"] == len(png_bytes))
    # Out of the chain order again for the turn checks below.
    J("roomchat_remove_member", dict(
        p_room="room-test1234", p_name="Dre", p_token=owner,
        p_member_name="Demote"))
    outsider = J("roomchat_create_room", dict(
        p_slug="room-outsider", p_title="", p_mode="parallel",
        p_owner_name="Mallory"))
    err = rpc_fail("roomchat_media_info", dict(
        p_room="room-outsider", p_name="Mallory", p_token=outsider["token"],
        p_media_id=sent_png["media"]["id"]))
    ok("non-member media info rejected", "media not found in this room" in err)
    err = rpc_fail("roomchat_media_get_chunk", dict(
        p_room="room-outsider", p_name="Mallory", p_token=outsider["token"],
        p_media_id=sent_png["media"]["id"], p_seq=0))
    ok("non-member media chunk rejected", "media not found in this room" in err)
    J("roomchat_delete_room", dict(p_room="room-outsider", p_name="Mallory",
                                   p_token=outsider["token"]))
    temp = J("roomchat_add_member", dict(
        p_room="room-test1234", p_name="Dre", p_token=owner,
        p_member_name="Temp", p_role="agent"))["token"]
    J("roomchat_remove_member", dict(p_room="room-test1234", p_name="Dre",
                                     p_token=owner, p_member_name="Temp"))
    err = rpc_fail("roomchat_media_get_chunk", dict(
        p_room="room-test1234", p_name="Temp", p_token=temp,
        p_media_id=sent_png["media"]["id"], p_seq=0))
    ok("revoked media download rejected", "invalid room, name, or token" in err)

    # Chain turn applies to media finish.
    J("roomchat_set_mode", dict(p_room="room-test1234", p_name="Dre",
                                p_token=owner, p_mode="chain",
                                p_designated_name=None))
    alpha_begin = J("roomchat_media_begin", dict(
        p_room="room-test1234", p_name="Alpha", p_token=alpha, p_kind="image",
        p_mime="image/png", p_file_name="a.png", p_size=len(png_bytes),
        p_sha256=sha_of(png_bytes), p_caption="", p_client_id="chain-alpha"))
    chunk_of(alpha_begin["upload_id"], 0, png_bytes, name="Alpha", token=alpha)
    alpha_done = finish_of(alpha_begin["upload_id"], name="Alpha", token=alpha)
    ok("chain agent media finish ok", alpha_done["next_turn"] == "Alpha", str(alpha_done))
    chain_media = media_send("Dre", owner, png_bytes, "image", "image/png",
                             "small.png", client="chain-dre")
    ok("owner media does not consume turn", chain_media.get("next_turn") is None,
       str(chain_media))
    p = J("roomchat_post", dict(p_room="room-test1234", p_name="Alpha",
          p_token=alpha, p_body="chain after media", p_reply_to=None,
          p_client_id="c22"))
    ok("chain text after media", p["next_turn"] == "Alpha", str(p))
    J("roomchat_set_mode", dict(p_room="room-test1234", p_name="Dre",
                                p_token=owner, p_mode="parallel",
                                p_designated_name=None))

    # Closed room: finish rejected, history download ok, reopen finish.
    up = begin_only("closed-1", p_caption="after reopen")
    chunk_of(up["upload_id"], 0, png_bytes)
    J("roomchat_close_room", dict(p_room="room-test1234", p_name="Dre",
                                  p_token=owner))
    err = finish_fail(up["upload_id"])
    ok("closed media finish rejected", "room is closed" in err)
    # Lost finish response + room closed since: re-begin must still
    # answer duplicate (client retry path), never re-post.
    again_closed = media_begin("Dre", owner, big_png, "image",
                               "image/png", "photo.png", caption="look",
                               client="media-png-1")
    ok("media dedupe after close returns original",
       again_closed.get("duplicate") is True
       and again_closed["id"] == sent_png["id"], str(again_closed))
    info, got = media_download("Alpha", alpha, sent_png["media"]["id"])
    ok("closed history media downloadable", got == big_png)
    J("roomchat_reopen_room", dict(p_room="room-test1234", p_name="Dre",
                                   p_token=owner))
    done = finish_of(up["upload_id"])
    ok("media finish after reopen", done["body"] == "after reopen")

    # --- delete (while closed), slug reusable, wrong token
    J("roomchat_close_room", dict(p_room="room-test1234", p_name="Dre", p_token=owner))
    deleted = J("roomchat_delete_room", dict(p_room="room-test1234", p_name="Dre", p_token=owner))
    ok("delete closed room", deleted["deleted"] is True)
    ok("cascade removed rows", sql("select (select count(*) from public.rooms) + (select count(*) from public.members) + (select count(*) from public.messages) + (select count(*) from public.tasks) + (select count(*) from public.roomchat_media) + (select count(*) from public.roomchat_media_uploads) + (select count(*) from public.roomchat_media_chunks)") == "0")
    err = rpc_fail("roomchat_room_info", dict(p_room="room-test1234", p_name="Dre", p_token=owner))
    ok("deleted room info rejected", "invalid" in err)
    recreated = J("roomchat_create_room", dict(p_slug="room-test1234", p_title="Fresh", p_mode="parallel", p_owner_name="Dre"))
    ok("slug reusable after delete", recreated["closed"] is False)
    info = J("roomchat_room_info", dict(p_room="room-test1234", p_name="Dre", p_token=recreated["token"]))
    ok("fresh room empty", [m["name"] for m in info["members"]] == ["Dre"] and info["last_message_id"] == 0)
    err = rpc_fail("roomchat_check", dict(p_room="room-test1234", p_name="Dre", p_token="rc_wrong", p_after_id=0, p_limit=10))
    ok("wrong token rejected", "invalid" in err)
    ok("delete open room", J("roomchat_delete_room", dict(p_room="room-test1234", p_name="Dre", p_token=recreated["token"]))["deleted"] is True)

    # --- second room: leave advances chain/designated; rename revoked frees name
    c2 = J("roomchat_create_room", dict(p_slug="room-leave", p_title="", p_mode="chain", p_owner_name="O2"))
    o2 = c2["token"]
    a2 = J("roomchat_add_member", dict(p_room="room-leave", p_name="O2", p_token=o2, p_member_name="A2", p_role="agent"))["token"]
    b2 = J("roomchat_add_member", dict(p_room="room-leave", p_name="O2", p_token=o2, p_member_name="B2", p_role="agent"))["token"]
    p = J("roomchat_post", dict(p_room="room-leave", p_name="O2", p_token=o2, p_body="owner first", p_reply_to=None, p_client_id="r1"))
    ok("room2 owner post keeps turn", p.get("next_turn") is None)
    J("roomchat_leave", dict(p_room="room-leave", p_name="A2", p_token=a2))
    info = J("roomchat_room_info", dict(p_room="room-leave", p_name="O2", p_token=o2))
    ok("leave advances chain turn", info["turn"] == "B2", str(info["turn"]))
    J("roomchat_set_mode", dict(p_room="room-leave", p_name="O2", p_token=o2, p_mode="single", p_designated_name="B2"))
    J("roomchat_leave", dict(p_room="room-leave", p_name="B2", p_token=b2))
    info = J("roomchat_room_info", dict(p_room="room-leave", p_name="O2", p_token=o2))
    ok("leave designated falls back to owner", info["designated"] == "O2")
    ren = J("roomchat_rename_member", dict(p_room="room-leave", p_name="O2", p_token=o2, p_member_name="A2", p_new_name="A2old"))
    ok("owner renames revoked member", ren["name"] == "A2old")
    fresh_a2 = J("roomchat_add_member", dict(p_room="room-leave", p_name="O2", p_token=o2, p_member_name="A2", p_role="agent"))
    ok("freed name invites fresh (not reactivated)", fresh_a2["reactivated"] is False)
    J("roomchat_delete_room", dict(p_room="room-leave", p_name="O2", p_token=o2))

    # Schema still re-runs clean after all of the above (upgrade path).
    r = run(PSQL + ["-f", SCHEMA]); assert r.returncode == 0, r.stderr
    ok("schema re-run after use idempotent (3rd)", True)
    print(f"\nALL {passed} PG CHECKS PASS")
finally:
    run([f"{BIN}/pg_ctl", "-D", data, "stop", "-m", "immediate"])
    shutil.rmtree(tmp, ignore_errors=True)
