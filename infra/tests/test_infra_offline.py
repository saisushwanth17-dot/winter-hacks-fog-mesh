"""Offline validation tests for ZeroVis AWS SAM template, ASL, packaging, and config."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
INFRA_DIR = REPO_ROOT / "infra"
TEMPLATE_PATH = INFRA_DIR / "template.yaml"
ASL_PATH = INFRA_DIR / "statemachine" / "fog_escalation.asl.json"
SAMCONFIG_PATH = INFRA_DIR / "samconfig.toml"
SAMCONFIG_EXAMPLE_PATH = INFRA_DIR / "samconfig.example.toml"

RESERVED_LAMBDA_ENV_VARS = {
    "AWS_REGION",
    "AWS_DEFAULT_REGION",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_LAMBDA_FUNCTION_NAME",
    "AWS_LAMBDA_FUNCTION_MEMORY_SIZE",
    "AWS_LAMBDA_FUNCTION_VERSION",
    "LAMBDA_TASK_ROOT",
    "LAMBDA_RUNTIME_DIR",
}


class _CfnTag:
    """Wrapper preserving CloudFormation intrinsic YAML tags for inspection."""

    def __init__(self, tag: str, value: Any) -> None:
        self.tag = tag
        self.value = value

    def __repr__(self) -> str:
        return f"_CfnTag({self.tag!r}, {self.value!r})"


class _CfnLoader(yaml.SafeLoader):
    """YAML SafeLoader supporting AWS CloudFormation short-form tags."""


def _cfn_constructor(loader: yaml.SafeLoader, tag_suffix: str, node: yaml.Node) -> _CfnTag:
    if isinstance(node, yaml.ScalarNode):
        value: Any = loader.construct_scalar(node)
    elif isinstance(node, yaml.SequenceNode):
        value = loader.construct_sequence(node, deep=True)
    elif isinstance(node, yaml.MappingNode):
        value = loader.construct_mapping(node, deep=True)
    else:
        value = None
    return _CfnTag(tag_suffix, value)


_CfnLoader.add_multi_constructor("!", _cfn_constructor)


def _load_template() -> dict[str, Any]:
    raw = TEMPLATE_PATH.read_text(encoding="utf-8")
    parsed = yaml.load(raw, Loader=_CfnLoader)
    assert isinstance(parsed, dict)
    return parsed


def _collect_refs(obj: Any) -> set[str]:
    """Extract logical resource/parameter names referenced via !Ref, !GetAtt, !Sub, or DependsOn."""
    refs: set[str] = set()
    if isinstance(obj, _CfnTag):
        if obj.tag == "Ref" and isinstance(obj.value, str):
            refs.add(obj.value)
        elif obj.tag == "GetAtt":
            if isinstance(obj.value, str):
                refs.add(obj.value.split(".", 1)[0])
            elif isinstance(obj.value, list) and obj.value:
                refs.add(str(obj.value[0]))
        elif obj.tag == "Sub":
            text = obj.value if isinstance(obj.value, str) else (obj.value[0] if isinstance(obj.value, list) and obj.value else "")
            for match in re.findall(r"\$\{([A-Za-z0-9_]+)(?:\.[^}]+)?\}", str(text)):
                if not match.startswith("AWS::"):
                    refs.add(match)
            if isinstance(obj.value, list) and len(obj.value) > 1:
                refs.update(_collect_refs(obj.value[1]))
        else:
            refs.update(_collect_refs(obj.value))
    elif isinstance(obj, dict):
        for v in obj.values():
            refs.update(_collect_refs(v))
    elif isinstance(obj, list):
        for item in obj:
            refs.update(_collect_refs(item))
    return refs


def test_template_top_level_and_parameters() -> None:
    tpl = _load_template()
    assert tpl["AWSTemplateFormatVersion"] == "2010-09-09"
    assert tpl["Transform"] == "AWS::Serverless-2016-10-31"
    assert "ZeroVis" in tpl["Description"]

    params = tpl["Parameters"]
    assert params["AmplifyOrigin"]["Default"] == "http://localhost:5173"
    assert params["AllowLocalhostCors"]["Default"] == "false"
    assert set(params["AllowLocalhostCors"]["AllowedValues"]) == {"true", "false"}
    assert "UseDualCorsOrigins" in tpl.get("Conditions", {})
    assert params["NotificationsEnabled"]["Default"] == "false"
    assert set(params["NotificationsEnabled"]["AllowedValues"]) == {"true", "false"}
    assert params["ResetAuthToken"]["NoEcho"] is True
    assert params["TelemetryIngestToken"]["NoEcho"] is True
    assert params["MockWebPush"]["Default"] == "false"
    assert set(params["MockWebPush"]["AllowedValues"]) == {"true", "false"}
    assert params["VapidPrivateKeyParameter"]["Default"] == "/zerovis/notifications/vapid-private-key"
    assert params["MockPolly"]["Default"] == "false"
    assert set(params["MockPolly"]["AllowedValues"]) == {"true", "false"}
    assert params["LogRetentionDays"]["Default"] == 14


def test_dynamodb_schemas_and_ttl() -> None:
    tpl = _load_template()
    resources = tpl["Resources"]

    telemetry = resources["FogTelemetryEventsTable"]
    assert telemetry["Type"] == "AWS::DynamoDB::Table"
    t_props = telemetry["Properties"]
    assert t_props["BillingMode"] == "PAY_PER_REQUEST"
    assert t_props["AttributeDefinitions"] == [
        {"AttributeName": "PK", "AttributeType": "S"},
        {"AttributeName": "SK", "AttributeType": "S"},
    ]
    assert t_props["KeySchema"] == [
        {"AttributeName": "PK", "KeyType": "HASH"},
        {"AttributeName": "SK", "KeyType": "RANGE"},
    ]
    assert t_props["TimeToLiveSpecification"] == {"AttributeName": "expiresAt", "Enabled": True}
    assert "GlobalSecondaryIndexes" not in t_props
    assert "TableName" not in t_props

    state = resources["CorridorSegmentStateTable"]
    assert state["Type"] == "AWS::DynamoDB::Table"
    s_props = state["Properties"]
    assert s_props["BillingMode"] == "PAY_PER_REQUEST"
    assert s_props["AttributeDefinitions"] == [
        {"AttributeName": "PK", "AttributeType": "S"},
        {"AttributeName": "SK", "AttributeType": "S"},
    ]
    assert s_props["KeySchema"] == [
        {"AttributeName": "PK", "KeyType": "HASH"},
        {"AttributeName": "SK", "KeyType": "RANGE"},
    ]
    assert "GlobalSecondaryIndexes" not in s_props
    assert "TableName" not in s_props

    subs = resources["PushSubscriptionsTable"]
    assert subs["Type"] == "AWS::DynamoDB::Table"
    sub_props = subs["Properties"]
    assert sub_props["BillingMode"] == "PAY_PER_REQUEST"
    assert sub_props["TimeToLiveSpecification"] == {"AttributeName": "expiresAt", "Enabled": True}
    assert sub_props["GlobalSecondaryIndexes"][0]["IndexName"] == "CorridorSubscribersIndex"
    assert sub_props["GlobalSecondaryIndexes"][0]["KeySchema"] == [
        {"AttributeName": "GSI1PK", "KeyType": "HASH"},
        {"AttributeName": "GSI1SK", "KeyType": "RANGE"},
    ]

    deliv = resources["NotificationDeliveryRecordsTable"]
    assert deliv["Type"] == "AWS::DynamoDB::Table"
    d_props = deliv["Properties"]
    assert d_props["BillingMode"] == "PAY_PER_REQUEST"
    assert d_props["TimeToLiveSpecification"] == {"AttributeName": "expiresAt", "Enabled": True}


def test_http_api_cors_throttling_and_routes() -> None:
    tpl = _load_template()
    resources = tpl["Resources"]
    api = resources["ZeroVisHttpApi"]
    assert api["Type"] == "AWS::Serverless::HttpApi"
    props = api["Properties"]
    assert props["StageName"] == "$default"
    assert "ThrottlingRateLimit" in props["DefaultRouteSettings"]
    assert "ThrottlingBurstLimit" in props["DefaultRouteSettings"]

    cors = props["CorsConfiguration"]
    assert "GET" in cors["AllowMethods"]
    assert "POST" in cors["AllowMethods"]
    assert "PATCH" in cors["AllowMethods"]
    assert "DELETE" in cors["AllowMethods"]
    assert "OPTIONS" in cors["AllowMethods"]
    allow_origins = cors["AllowOrigins"]
    if isinstance(allow_origins, _CfnTag):
        assert allow_origins.tag == "If"
        assert allow_origins.value[0] == "UseDualCorsOrigins"
        assert "http://localhost:5173" in allow_origins.value[1]
        assert "*" not in str(allow_origins.value)
    else:
        assert "http://localhost:5173" in allow_origins
        assert "*" not in allow_origins
    assert "X-Reset-Token" in cors["AllowHeaders"]
    assert "X-Telemetry-Ingest-Token" in cors["AllowHeaders"]
    assert "X-Subscription-Token" in cors["AllowHeaders"]

    observed_routes: set[tuple[str, str]] = set()
    for res_body in resources.values():
        if res_body.get("Type") == "AWS::Serverless::Function":
            for ev in res_body.get("Properties", {}).get("Events", {}).values():
                ev_props = ev.get("Properties", {})
                method = ev_props.get("Method", "").upper()
                path = ev_props.get("Path", "")
                assert method != "OPTIONS"
                observed_routes.add((method, path))

    assert observed_routes == {
        ("POST", "/telemetry"),
        ("GET", "/corridor/{corridorId}/state"),
        ("POST", "/corridor/{corridorId}/reset"),
        ("POST", "/voice/alert"),
        ("GET", "/notifications/config"),
        ("POST", "/notifications/subscriptions"),
        ("GET", "/notifications/subscriptions/{subscriptionId}"),
        ("PATCH", "/notifications/subscriptions/{subscriptionId}"),
        ("DELETE", "/notifications/subscriptions/{subscriptionId}"),
    }


def test_consensus_and_state_lambdas_packaging_env_iam_and_logs() -> None:
    tpl = _load_template()
    resources = tpl["Resources"]

    # TelemetryFunction
    tel = resources["TelemetryFunction"]
    assert tel["Type"] == "AWS::Serverless::Function"
    t_props = tel["Properties"]
    assert t_props["CodeUri"] == "../backend/"
    assert t_props["Handler"] == "consensus.handler.telemetry_handler"
    assert t_props["Runtime"] == "python3.11"
    t_env = t_props["Environment"]["Variables"]
    assert isinstance(t_env["TELEMETRY_TABLE_NAME"], _CfnTag)
    assert t_env["TELEMETRY_TABLE_NAME"].value == "FogTelemetryEventsTable"
    assert isinstance(t_env["SEGMENT_TABLE_NAME"], _CfnTag)
    assert t_env["SEGMENT_TABLE_NAME"].value == "CorridorSegmentStateTable"
    assert isinstance(t_env["STATE_MACHINE_ARN"], _CfnTag)
    assert t_env["STATE_MACHINE_ARN"].value == "FogEscalationStateMachine"
    assert "/var/task/consensus" in t_env["PYTHONPATH"]
    assert "/var/runtime" in t_env["PYTHONPATH"]
    assert not (RESERVED_LAMBDA_ENV_VARS & set(t_env.keys()))

    # Verify handler entrypoint exists inside CodeUri
    backend_dir = (INFRA_DIR / t_props["CodeUri"]).resolve()
    handler_mod = backend_dir / "consensus" / "handler.py"
    assert handler_mod.is_file()
    handler_src = handler_mod.read_text(encoding="utf-8")
    assert "def telemetry_handler(" in handler_src
    assert "def get_state_handler(" in handler_src
    assert "def reset_corridor_handler(" in handler_src
    assert (backend_dir / "shared" / "constants.py").is_file()
    assert (backend_dir / "shared" / "models.py").is_file()

    # Telemetry IAM scoped strictly to the two tables + StartExecution on state machine
    t_stmts = t_props["Policies"][0]["Statement"]
    t_actions = {act for s in t_stmts for act in s["Action"]}
    assert t_actions == {
        "dynamodb:PutItem",
        "dynamodb:Query",
        "dynamodb:GetItem",
        "dynamodb:UpdateItem",
        "dynamodb:ConditionCheckItem",
        "ssm:GetParameter",
        "states:StartExecution",
    }
    assert t_env["NOTIFICATIONS_ENABLED"].value == "NotificationsEnabled"
    assert t_env["TELEMETRY_INGEST_TOKEN"].value == "TelemetryIngestToken"
    for s in t_stmts:
        assert s["Effect"] == "Allow"
        assert isinstance(s["Resource"], _CfnTag) and s["Resource"].tag in {"GetAtt", "Ref", "Sub"}

    # CorridorStateFunction
    st = resources["CorridorStateFunction"]
    assert st["Type"] == "AWS::Serverless::Function"
    s_props = st["Properties"]
    assert s_props["CodeUri"] == "../backend/"
    assert s_props["Handler"] == "consensus.handler.get_state_handler"
    assert s_props["Runtime"] == "python3.11"
    s_env = s_props["Environment"]["Variables"]
    assert s_env["SEGMENT_TABLE_NAME"].value == "CorridorSegmentStateTable"
    assert "TELEMETRY_TABLE_NAME" not in s_env
    assert not (RESERVED_LAMBDA_ENV_VARS & set(s_env.keys()))
    s_stmts = s_props["Policies"][0]["Statement"]
    assert len(s_stmts) == 1
    assert s_stmts[0]["Action"] == ["dynamodb:Query"]
    assert s_stmts[0]["Resource"].value == "CorridorSegmentStateTable.Arn"

    # CorridorResetFunction
    rst = resources["CorridorResetFunction"]
    assert rst["Type"] == "AWS::Serverless::Function"
    r_props = rst["Properties"]
    assert r_props["CodeUri"] == "../backend/"
    assert r_props["Handler"] == "consensus.handler.reset_corridor_handler"
    r_env = r_props["Environment"]["Variables"]
    assert "ALLOWED_RESET_CORRIDORS" in r_env
    assert "RESET_AUTH_TOKEN" in r_env
    r_actions = {act for s in r_props["Policies"][0]["Statement"] for act in s["Action"]}
    assert {"dynamodb:Query", "dynamodb:UpdateItem", "dynamodb:BatchWriteItem", "dynamodb:DeleteItem"}.issubset(r_actions)

    # Log group name consistency
    assert resources["TelemetryLogGroup"]["Properties"]["LogGroupName"].value == "/aws/lambda/${AWS::StackName}-telemetry"
    assert t_props["FunctionName"].value == "${AWS::StackName}-telemetry"
    assert "TelemetryLogGroup" in tel.get("DependsOn", [])
    assert resources["CorridorStateLogGroup"]["Properties"]["LogGroupName"].value == "/aws/lambda/${AWS::StackName}-corridor-state"
    assert s_props["FunctionName"].value == "${AWS::StackName}-corridor-state"
    assert "CorridorStateLogGroup" in st.get("DependsOn", [])
    assert resources["CorridorResetLogGroup"]["Properties"]["LogGroupName"].value == "/aws/lambda/${AWS::StackName}-corridor-reset"
    assert r_props["FunctionName"].value == "${AWS::StackName}-corridor-reset"
    assert "CorridorResetLogGroup" in rst.get("DependsOn", [])


def test_voice_lambda_packaging_handler_iam_and_log_consistency() -> None:
    tpl = _load_template()
    resources = tpl["Resources"]
    fn = resources["VoiceAlertFunction"]
    assert fn["Type"] == "AWS::Serverless::Function"
    props = fn["Properties"]
    assert props["CodeUri"] == "../backend/voice/"
    assert props["Handler"] == "handler.lambda_handler"
    assert props["Runtime"] == "python3.11"
    assert props["Timeout"] == 10
    assert props["MemorySize"] == 256

    code_dir = (INFRA_DIR / props["CodeUri"]).resolve()
    assert code_dir.is_dir()
    module_name, func_name = props["Handler"].split(".", 1)
    handler_file = code_dir / f"{module_name}.py"
    assert handler_file.is_file()
    assert f"def {func_name}(" in handler_file.read_text(encoding="utf-8")
    assert (code_dir / "polly_service.py").is_file()
    assert (code_dir / "templates.py").is_file()
    req_txt = (code_dir / "requirements.txt").read_text(encoding="utf-8")
    assert "strands-agents" not in req_txt

    env_vars = props["Environment"]["Variables"]
    assert "MOCK_POLLY" in env_vars
    assert not (RESERVED_LAMBDA_ENV_VARS & set(env_vars.keys()))

    statements = props["Policies"][0]["Statement"]
    assert len(statements) == 1
    stmt = statements[0]
    assert stmt["Effect"] == "Allow"
    assert stmt["Action"] == ["polly:SynthesizeSpeech"]
    assert stmt["Resource"] == "*"

    lg = resources["VoiceAlertLogGroup"]
    assert lg["Type"] == "AWS::Logs::LogGroup"
    assert lg["Properties"]["LogGroupName"].value == "/aws/lambda/${AWS::StackName}-voice-alert"
    assert props["FunctionName"].value == "${AWS::StackName}-voice-alert"
    assert "VoiceAlertLogGroup" in fn.get("DependsOn", [])


def test_no_circular_dependencies_and_valid_outputs() -> None:
    tpl = _load_template()
    resources = tpl["Resources"]
    params = set(tpl.get("Parameters", {}).keys())

    graph: dict[str, set[str]] = {}
    for res_name, res_body in resources.items():
        deps = _collect_refs(res_body)
        depends_on = res_body.get("DependsOn", [])
        if isinstance(depends_on, str):
            deps.add(depends_on)
        elif isinstance(depends_on, list):
            deps.update(str(d) for d in depends_on)
        graph[res_name] = {d for d in deps if d in resources}
        all_non_param_refs = {d for d in deps if d not in params}
        assert all_non_param_refs.issubset(set(resources.keys())), (
            f"{res_name} references unknown symbols: {all_non_param_refs - set(resources.keys())}"
        )

    visiting: set[str] = set()
    visited: set[str] = set()

    def _dfs(node: str) -> None:
        if node in visited:
            return
        assert node not in visiting, f"Circular dependency detected involving {node}"
        visiting.add(node)
        for nxt in graph.get(node, set()):
            _dfs(nxt)
        visiting.remove(node)
        visited.add(node)

    for res_name in graph:
        _dfs(res_name)

    outputs = tpl["Outputs"]
    for req_out in (
        "ApiBaseUrl",
        "StateMachineArn",
        "FogTelemetryEventsTableName",
        "CorridorSegmentStateTableName",
        "TelemetryFunctionName",
        "CorridorStateFunctionName",
        "CorridorResetFunctionName",
        "VoiceAlertFunctionName",
        "PushSubscriptionsTableName",
        "NotificationDeliveryRecordsTableName",
        "NotificationSubscriptionFunctionName",
        "NotificationDispatcherFunctionName",
    ):
        assert req_out in outputs

    for out_name, out_body in outputs.items():
        out_refs = _collect_refs(out_body) - params
        assert out_refs.issubset(set(resources.keys())), f"Output {out_name} references missing resource"

    assert "FogEscalationStateMachine" in resources
    sm_props = resources["FogEscalationStateMachine"]["Properties"]
    assert sm_props["Type"] == "STANDARD"
    assert sm_props["DefinitionUri"] == "statemachine/fog_escalation.asl.json"
    assert "NotificationDispatcherFunctionArn" in sm_props["DefinitionSubstitutions"]
    assert "NotificationsEnabled" in sm_props["DefinitionSubstitutions"]
    assert "CorridorResetFunction" in resources


def test_notification_lambdas_packaging_env_iam_and_logs() -> None:
    tpl = _load_template()
    resources = tpl["Resources"]

    sub_fn = resources["NotificationSubscriptionFunction"]
    sub_props = sub_fn["Properties"]
    assert sub_props["Runtime"] == "nodejs22.x"
    assert sub_props["CodeUri"] == "../backend/notifications/"
    assert sub_props["Handler"] == "subscriptionHandler.lambdaHandler"
    assert "NotificationSubscriptionLogGroup" in sub_fn.get("DependsOn", [])
    sub_dir = (INFRA_DIR / sub_props["CodeUri"]).resolve()
    assert (sub_dir / "subscriptionHandler.js").is_file()
    assert (sub_dir / "package.json").is_file()
    assert (sub_dir / "package-lock.json").is_file()

    disp_fn = resources["NotificationDispatcherFunction"]
    disp_props = disp_fn["Properties"]
    assert disp_props["Runtime"] == "nodejs22.x"
    assert disp_props["CodeUri"] == "../backend/notifications/"
    assert disp_props["Handler"] == "dispatcherHandler.lambdaHandler"
    assert "NotificationDispatcherLogGroup" in disp_fn.get("DependsOn", [])
    assert (sub_dir / "dispatcherHandler.js").is_file()

    disp_actions = {
        act for s in disp_props["Policies"][0]["Statement"] for act in s["Action"]
    }
    assert {
        "dynamodb:Query",
        "dynamodb:GetItem",
        "dynamodb:DeleteItem",
        "dynamodb:PutItem",
        "dynamodb:UpdateItem",
        "ssm:GetParameter",
    }.issubset(disp_actions)
    for stmt in disp_props["Policies"][0]["Statement"]:
        assert stmt["Resource"] != "*"

    sm_actions = {
        act
        for s in resources["FogEscalationStateMachine"]["Properties"]["Policies"][0]["Statement"]
        for act in s["Action"]
    }
    assert "lambda:InvokeFunction" in sm_actions


def test_asl_structure_transitions_and_error_handling() -> None:
    asl = json.loads(ASL_PATH.read_text(encoding="utf-8"))
    assert asl["StartAt"] == "EvaluateSeverity"
    states = asl["States"]

    required_states = {
        "EvaluateSeverity",
        "TransitionToPatchyFog",
        "TransitionToPileupRisk",
        "RecoverToClear",
        "UpdateCorridorState",
        "LogEscalationMetric",
        "Done",
    }
    assert required_states.issubset(set(states.keys()))

    eval_state = states["EvaluateSeverity"]
    assert eval_state["Type"] == "Choice"
    first_rule_text = json.dumps(eval_state["Choices"][0])
    assert '"IsPresent": false' in first_rule_text
    assert '"IsString"' not in first_rule_text
    assert '"IsNumeric"' not in first_rule_text

    eval_text = json.dumps(eval_state)
    for locked_field in (
        "corridorId",
        "geohash",
        "previousState",
        "newState",
        "consensusScore",
        "activeVehicles",
        "recommendedSpeedKmph",
        "timestampMs",
        "eventId",
        "stateVersion",
        "transitionVersion",
        "resetGeneration",
        "expiresAtMs",
        "simulation",
        "notificationEligible",
    ):
        assert f"$.{locked_field}" in eval_text

    assert "StaleExecutionSkipped" in states
    assert "RouteStateUpdateDomain" in states
    assert "UpdateTrustedCorridorState" in states
    assert "CheckNotificationsEnabledFlag" in states
    assert "CheckNotificationEligibility" in states
    assert "NotificationSkipped" in states
    assert "DispatchHazardNotifications" in states
    assert "NotificationDispatchFailed" in states
    disp_state = states["DispatchHazardNotifications"]
    assert disp_state["Resource"] == "arn:aws:states:::lambda:invoke"
    assert disp_state["ResultPath"] == "$.notificationDispatchResult"
    assert any("States.ALL" in c.get("ErrorEquals", []) for c in disp_state.get("Catch", []))

    terminal_states = {
        name for name, st in states.items() if st.get("Type") in {"Succeed", "Fail"} or st.get("End") is True
    }
    assert "Done" in terminal_states
    assert states["Done"]["Type"] == "Succeed"

    for name, st in states.items():
        if "Next" in st:
            assert st["Next"] in states, f"{name}.Next -> {st['Next']} missing"
        if "Default" in st:
            assert st["Default"] in states, f"{name}.Default -> {st['Default']} missing"
        for choice in st.get("Choices", []):
            assert choice["Next"] in states, f"{name} choice -> {choice['Next']} missing"
        for catcher in st.get("Catch", []):
            assert catcher["Next"] in states, f"{name} catch -> {catcher['Next']} missing"

    upd = states["UpdateCorridorState"]
    assert upd["Resource"] == "arn:aws:states:::dynamodb:updateItem"
    cond_expr = upd["Parameters"]["ConditionExpression"]
    assert "attribute_exists(PK)" in cond_expr
    assert "transitionVersion = :tver" in cond_expr
    assert "resetGeneration = :gen" in cond_expr
    assert "lastUpdatedMs" not in upd["Parameters"]["UpdateExpression"]
    retry_errors = {err for r in upd.get("Retry", []) for err in r.get("ErrorEquals", [])}
    assert "DynamoDB.ConditionalCheckFailedException" not in retry_errors
    assert "States.ALL" not in retry_errors
    catch_errors = {err for c in upd.get("Catch", []) for err in c.get("ErrorEquals", [])}
    assert "DynamoDB.ConditionalCheckFailedException" in catch_errors

    metric_state = states["LogEscalationMetric"]
    assert metric_state["Resource"] == "arn:aws:states:::aws-sdk:cloudwatch:putMetricData"
    assert metric_state["Parameters"]["Namespace"] == "ZeroVis/Corridor"


def test_samconfig_and_example_no_secrets_and_valid_defaults() -> None:
    for cfg_path in (SAMCONFIG_EXAMPLE_PATH, SAMCONFIG_PATH):
        if cfg_path == SAMCONFIG_PATH and not cfg_path.exists():
            continue
        content = cfg_path.read_text(encoding="utf-8")
        assert 'stack_name = "zerovis"' in content
        assert 'region = "ap-south-1"' in content
        assert "use_container = false" in content
        assert not re.search(r"\b\d{12}\b", content)
        assert "AKIA" not in content
        assert "ASIA" not in content
