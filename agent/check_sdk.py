"""Instantiate the pinned SDK with dummy values; prohibit network access."""
import contextlib
import asyncio
import importlib.metadata
import json
import os
import socket
from unittest.mock import patch

from repair_bridge import BUNDLE_SYSTEM_PROMPT, JAVASCRIPT_SYSTEM_PROMPT, SYSTEM_PROMPT, build_agent, build_query, output_format


def no_network(*args, **kwargs):
    raise RuntimeError("Network is prohibited during the SDK compatibility check.")


async def inspect_mock_wire_body(agent, expected_thinking):
    import httpx
    from openai import AsyncOpenAI

    sdk_model = agent._get_llm()
    client = sdk_model._client
    params = client._build_request_params(
        messages=[{"role": "user", "content": "Offline serialization check only."}],
        tools=None, temperature=None, top_p=None, model=None, stop=None,
        max_tokens=None, stream=False,
    )
    client._move_openai_extra_body_extensions(params)
    assert params["max_tokens"] == 4096
    assert params["temperature"] == 0.7
    assert params["top_p"] == 0.8
    assert params["extra_body"]["enable_thinking"] is expected_thinking
    assert "extraBody" not in params
    assert sdk_model.model_client_config.timeout == 120.0
    assert str(sdk_model.model_client_config.api_mode.value) == "chat_completions"
    captured = {}

    def respond(request):
        captured["path"] = request.url.path
        captured["body"] = json.loads(request.content)
        return httpx.Response(200, json={
            "id": "offline-only", "object": "chat.completion", "created": 0,
            "model": "Qwen3.8-Flash-Next",
            "choices": [{"index": 0, "message": {"role": "assistant", "content": "offline"}, "finish_reason": "stop"}],
        })

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
        async with AsyncOpenAI(api_key="offline-placeholder-not-a-secret", base_url="http://192.168.50.20:3001/v1", http_client=transport, max_retries=0) as openai:
            await openai.chat.completions.create(**params)
    assert captured["path"] == "/v1/chat/completions"
    assert captured["body"]["max_tokens"] == 4096
    assert captured["body"]["temperature"] == 0.7
    assert captured["body"]["top_p"] == 0.8
    assert captured["body"]["enable_thinking"] is expected_thinking
    assert "extra_body" not in captured["body"] and "extraBody" not in captured["body"]
    return {"maxTokens": 4096, "timeoutSeconds": 120, "temperature": 0.7, "topP": 0.8, "enableThinking": expected_thinking, "chatCompletionsPathVerified": True}


async def inspect_agent_messages(config, reject_thinking=False, *, bundle=False):
    """Exercise the actual ReAct -> Model -> HTTP -> answer path in memory."""
    import httpx
    from openai import AsyncOpenAI
    from openjiuwen.core.foundation.llm.request_context import is_disabled_thinking_fallback_allowed

    source = "const status = 'old';\r\n" + "// 原样源码保留：中文、引号、换行。\r\n" * 250
    request_data = {
        "task": "离线检查：保持输入与输出，不进行真实修复。",
        "files": [{"path": "app.js", "content": source}, {"path": "index.html", "content": '<main id="root">离线页面</main>\n'}],
        "failureEvidence": {
            "checks": [{"name": "成功对照", "passed": True}, {"name": "失败对照", "passed": False}],
            "observedRequests": [{"method": "GET", "path": "/api/products?keyword=%E6%B5%8B%E8%AF%95&page=2"}],
        },
    }
    mode = output_format(config)
    app_edits = [{"old": ["const status = 'old';"], "new": ["const status = 'new';"]}]
    explanation = "离线合成响应开头。" + "保留返回文本与中文。" * 200 + "离线合成响应结尾。"
    if bundle:
        state_source = "export const limit = 1;\r\n"
        request_data["files"].append({"path": "request-state.js", "content": state_source})
        request_data["editablePaths"] = ["app.js", "request-state.js"]
        expected_answer = json.dumps({"changes": [
            {"file": "app.js", "edits": app_edits},
            {"file": "request-state.js", "edits": [{"old": "limit = 1", "new": "limit = 2"}]},
        ], "explanation": explanation}, ensure_ascii=False)
        expected_system = BUNDLE_SYSTEM_PROMPT
        session_format = "bundle-edits"
    elif mode == "javascript":
        expected_answer = source.replace("const status = 'old';", "const status = 'new';")
        expected_system = JAVASCRIPT_SYSTEM_PROMPT
        session_format = mode
    else:
        expected_answer = json.dumps({"file": "app.js", "edits": app_edits, "explanation": explanation}, ensure_ascii=False)
        expected_system = SYSTEM_PROMPT
        session_format = mode
    query = build_query(request_data, mode)
    captured = []

    def respond(request):
        assert is_disabled_thinking_fallback_allowed() is False
        captured.append({"path": request.url.path, "body": json.loads(request.content)})
        if reject_thinking:
            return httpx.Response(400, json={"error": {"message": "enable_thinking false is unsupported", "type": "invalid_request_error", "param": "enable_thinking"}})
        return httpx.Response(200, json={
            "id": "offline-agent-only", "object": "chat.completion", "created": 0,
            "model": "Qwen3.8-Flash-Next",
            "choices": [{"index": 0, "message": {"role": "assistant", "content": expected_answer, "reasoning_content": "offline-only reasoning field"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 100, "completion_tokens": 100, "total_tokens": 200},
        })

    agent = build_agent(config, bundle=bundle)
    client = agent._get_llm()._client
    # Production invokes one candidate per fresh bridge process. In this shared
    # offline process the SDK otherwise retains default_session history between
    # cases, so isolate sessions to exercise the same fresh-conversation shape.
    agent_input = {"query": query, "conversation_id": f"offline-wire-{session_format}-{int(reject_thinking)}"}
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
        async with AsyncOpenAI(api_key="offline-placeholder-not-a-secret", base_url="http://192.168.50.20:3001/v1", http_client=transport, max_retries=0) as openai:
            with patch.object(client, "_create_async_openai_client", return_value=openai):
                if reject_thinking:
                    try:
                        await asyncio.wait_for(agent.invoke(agent_input), timeout=30)
                    except Exception:
                        pass
                    else:
                        raise AssertionError("A rejected request must fail without generating an answer.")
                else:
                    result = await asyncio.wait_for(agent.invoke(agent_input), timeout=30)
    assert len(captured) == 1
    if reject_thinking:
        assert captured[0]["body"].get("enable_thinking") is False
        return {"requestCount": 1, "implicitRetryAbsent": True, "disabledThinkingFallbackEnabled": False}
    body = captured[0]["body"]
    assert body["temperature"] == 0.7
    assert body["top_p"] == 0.8
    messages = body["messages"]
    assert [message["role"] for message in messages] == ["system", "user"]
    assert messages[0]["content"].strip() == expected_system.strip()
    assert messages[1]["content"] == query
    assert source in messages[1]["content"]
    if bundle:
        assert state_source in messages[1]["content"]
        assert "request-state.js：可编辑文件" in query
        assert "complete replacement app.js" not in query
    assert body.get("tools") in (None, [])
    assert result == {"result_type": "answer", "output": expected_answer}
    return {
        "requestCount": len(captured), "roles": [message["role"] for message in messages],
        "systemExact": messages[0]["content"] == expected_system,
        "systemExactAfterOuterWhitespace": messages[0]["content"].strip() == expected_system.strip(),
        "systemExtraTextAbsent": True,
        "queryExact": True, "sourceCharacters": len(source), "queryCharacters": len(query),
        "toolsAbsent": True, "responseExact": True, "responseCharacters": len(expected_answer),
        "enableThinking": body.get("enable_thinking"),
        "temperature": body["temperature"], "topP": body["top_p"],
        "outputFormat": session_format,
        "isolatedSession": True,
        "disabledThinkingFallbackEnabled": False,
    }


def main():
    dummy = {
        "WENXIU_MODEL_COST_MODE": "provided",
        "WENXIU_MODEL_API_KEY": "offline-placeholder-not-a-secret",
        "WENXIU_MODEL_BASE_URL": "http://192.168.50.20:3001/v1",
        "WENXIU_MODEL_NAME": "Qwen3.8-Flash-Next",
        "WENXIU_MODEL_MAX_TOKENS": "4096",
        "WENXIU_MODEL_TIMEOUT_SECONDS": "120",
        "WENXIU_MODEL_DISABLE_THINKING": "true",
        "WENXIU_MODEL_TEMPERATURE": "0.7",
        "WENXIU_MODEL_TOP_P": "0.8",
    }
    # Windows creates a loopback socketpair for its event-loop wakeup pipe.
    # Initialize that internal mechanism before forbidding SDK socket access.
    loop = asyncio.new_event_loop()
    try:
        with patch.object(socket.socket, "connect", no_network), \
                patch.object(socket, "create_connection", no_network), \
                open(os.devnull, "w", encoding="utf-8") as muted, \
                contextlib.redirect_stdout(muted), contextlib.redirect_stderr(muted):
            agent = build_agent(dummy)
            # Build the real SDK request and serialize through an in-memory HTTP
            # transport. The agent is never invoked and sockets remain prohibited.
            wire = loop.run_until_complete(inspect_mock_wire_body(agent, expected_thinking=False))
            thinking_agent = build_agent({**dummy, "WENXIU_MODEL_DISABLE_THINKING": "false"})
            thinking_wire = loop.run_until_complete(inspect_mock_wire_body(thinking_agent, expected_thinking=True))
            agent_messages = loop.run_until_complete(inspect_agent_messages({**dummy, "WENXIU_MODEL_DISABLE_THINKING": "false"}))
            javascript_messages = loop.run_until_complete(inspect_agent_messages({**dummy, "WENXIU_MODEL_OUTPUT_FORMAT": "javascript"}))
            bundle_messages = loop.run_until_complete(inspect_agent_messages({**dummy, "WENXIU_MODEL_OUTPUT_FORMAT": "javascript"}, bundle=True))
            rejected_request = loop.run_until_complete(inspect_agent_messages(dummy, reject_thinking=True))
    finally:
        loop.close()
    print(json.dumps({
        "sdk": importlib.metadata.version("openjiuwen"),
        "agent": type(agent).__name__,
        "configured": True,
        "networkAllowed": False,
        "inferenceInvoked": False,
        "mockWireVerified": wire,
        "thinkingMockWireVerified": thinking_wire,
        "agentMessagesVerified": agent_messages,
        "javascriptMessagesVerified": javascript_messages,
        "bundleMessagesVerified": bundle_messages,
        "rejectedRequestVerified": rejected_request,
    }))


if __name__ == "__main__":
    main()
