"""Mock pages and APIs of the other supported sites for the e2e test (served by server.py, chosen by Host header).
The shapes mirror what src/providers.js expects; they are not captures of the real services."""
import json, re, urllib.parse

GROK_ID = "33333333-3333-3333-3333-333333333333"
CLAUDE_ID = "11111111-aaaa-1111-aaaa-111111111111"
DEEPSEEK_ID = "22222222-aaaa-2222-aaaa-222222222222"
QWEN_ID = "44444444-aaaa-4444-aaaa-444444444444"
MISTRAL_ID = "55555555-aaaa-5555-aaaa-555555555555"
X_ID = "1800000000000000001"
PPLX_ID = "what-is-a-zip-file-abc123"

HOSTS = ["claude.ai", "chat.deepseek.com", "grok.com", "x.com", "chat.qwen.ai", "chat.mistral.ai", "www.perplexity.ai", "gemini.google.com"]
ANSWER = "Mock answer with **bold** text.\n\n```js\nconst x = 1;\n```"
PAGE_SETUP = {
    "claude.ai": "document.cookie='lastActiveOrg=org-1; path=/; secure'",
    "x.com": "document.cookie='ct0=csrf123; path=/; secure'",
    "chat.deepseek.com": "localStorage.setItem('userToken', JSON.stringify({value:'DS'}))",
    "chat.qwen.ai": "localStorage.setItem('token', 'QW')",
}

def page(host, fixtures):
    if host == "gemini.google.com":
        with open(f"{fixtures}/gemini.html", encoding="utf-8") as f: return f.read()
    name = {"claude.ai": "Claude", "chat.deepseek.com": "DeepSeek", "grok.com": "Grok", "x.com": "X", "chat.qwen.ai": "Qwen Chat",
            "chat.mistral.ai": "Le Chat", "www.perplexity.ai": "Perplexity"}[host]
    return f"<!doctype html><meta charset=utf-8><title>Mock chat - {name}</title><script>{PAGE_SETUP.get(host, '')}</script><p>{name} (mock page)</p>"

def api(host, path, query, headers, body):
    """Returns (status, json) or None when the path is a page."""
    if host == "claude.ai" and path.startswith("/api/"):
        if path.endswith("/chat_conversations_v2"):
            return 200, {"data": [{"uuid": CLAUDE_ID, "name": "Claude mock chat", "updated_at": "2026-01-02T00:00:00Z"}], "has_more": False}
        if CLAUDE_ID in path:
            return 200, {"name": "Claude mock chat", "current_leaf_message_uuid": "m2", "chat_messages": [
                {"uuid": "m1", "sender": "human", "index": 0, "content": [{"type": "text", "text": "Claude question"}]},
                {"uuid": "m2", "sender": "assistant", "index": 1, "parent_message_uuid": "m1", "content": [{"type": "text", "text": ANSWER}]}]}
    if host == "chat.deepseek.com" and path.startswith("/api/"):
        if headers.get("authorization") != "Bearer DS": return 401, {}
        ok = lambda data: (200, {"code": 0, "data": {"biz_code": 0, "biz_data": data}})
        if path.endswith("fetch_page"): return ok({"chat_sessions": [{"id": DEEPSEEK_ID, "title": "DeepSeek mock chat", "updated_at": 1767000000}], "has_more": False})
        return ok({"chat_session": {"title": "DeepSeek mock chat", "current_message_id": 2}, "chat_messages": [
            {"message_id": 1, "parent_id": None, "role": "USER", "content": "DeepSeek question"},
            {"message_id": 2, "parent_id": 1, "role": "ASSISTANT", "content": ANSWER}]})
    if host == "grok.com" and path.startswith("/rest/"):
        if path == "/rest/app-chat/conversations": return 200, {"conversations": [{"conversationId": GROK_ID, "title": "Grok mock chat", "modifyTime": "2026-01-02T00:00:00Z"}]}
        if path.endswith("/response-node"): return 200, {"responseNodes": [{"responseId": "u1"}, {"responseId": "a1", "parentResponseId": "u1"}]}
        if path.endswith("/load-responses"):
            if json.loads(body or b"{}").get("responseIds") != ["u1", "a1"]: return 400, {}
            return 200, {"responses": [{"responseId": "u1", "sender": "human", "message": "Grok question", "createTime": "2026-01-01T00:00:00Z"},
                                       {"responseId": "a1", "sender": "ASSISTANT", "message": ANSWER, "createTime": "2026-01-01T00:00:01Z"}]}
        return 200, {"conversation": {"title": "Grok mock chat"}}
    if host == "x.com" and path.startswith("/i/api/"):
        if headers.get("x-csrf-token") != "csrf123": return 401, {}
        if path.endswith("/GrokHistory"): return 200, {"data": {"grok_conversation_history": {"items": [{"grokConversation": {"rest_id": X_ID}, "title": "X Grok mock chat", "created_at_ms": 1767000000000}]}}}
        return 200, {"data": {"grok_conversation_items_by_rest_id": {"items": [
            {"chat_item_id": "1", "sender_type": "User", "message": "X question", "created_at_ms": 1767000000000},
            {"chat_item_id": "2", "sender_type": "Agent", "message": ANSWER, "created_at_ms": 1767000000001}]}}}
    if host == "chat.qwen.ai" and path.startswith("/api/"):
        if headers.get("authorization") != "Bearer QW": return 401, {}
        if path == "/api/v2/chats/": return 200, {"success": True, "data": [{"id": QWEN_ID, "title": "Qwen mock chat", "updated_at": 1767000000}] if query.get("page") == ["1"] else []}
        return 200, {"success": True, "data": {"title": "Qwen mock chat", "chat": {"history": {"currentId": "b", "messages": {
            "a": {"role": "user", "content": "Qwen question", "timestamp": 1}, "b": {"role": "assistant", "parentId": "a", "content": ANSWER, "timestamp": 2}}}}}}
    if host == "chat.mistral.ai" and path.startswith("/api/"):
        wrap = lambda *v: (200, [{"result": {"data": {"json": x}}} for x in v])
        if path.endswith("chat.last"): return wrap({"items": [{"id": MISTRAL_ID, "generatedTitle": "Mistral mock chat", "updatedAt": "2026-01-02T00:00:00Z"}]})
        return wrap({"title": "Mistral mock chat"}, {"items": [{"id": "u", "role": "user", "content": "Mistral question", "createdAt": "2026-01-01T00:00:01Z"},
                                                             {"id": "a", "role": "assistant", "content": ANSWER, "createdAt": "2026-01-01T00:00:02Z"}]})
    if host == "www.perplexity.ai" and path.startswith("/rest/"):
        if path == "/rest/thread/list_ask_threads": return 200, [{"slug": PPLX_ID, "title": "Perplexity mock chat", "last_query_datetime": "2026-01-02T00:00:00"}]
        return 200, {"thread_metadata": {"title": "Perplexity mock chat"}, "has_next_page": False, "entries": [
            {"uuid": "e1", "query_str": "Perplexity question", "blocks": [{"intended_usage": "ask_text", "markdown_block": {"answer": ANSWER}}]}]}
    return None
