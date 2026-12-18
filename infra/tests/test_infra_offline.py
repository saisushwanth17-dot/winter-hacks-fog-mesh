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
    assert params["AmplifyOrigin"]["Default"] == ""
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


def test_http_api_cors_throttling_and_safe_route_exposure() -> None:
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
    assert "OPTIONS" in cors["AllowMethods"]
    assert isinstance(cors["AllowOrigins"], _CfnTag)
    assert cors["AllowOrigins"].tag == "If"
    flattened = str(cors["AllowOrigins"].value)
    assert "http://localhost:5173" in flattened
    assert "AmplifyOrigin" in flattened

    # Ensure no explicit OPTIONS routes or unauthenticated destructive reset routes are exposed
    for res_name, res_body in resources.items():
        if res_body.get("Type") == "AWS::Serverless::Function":
            for ev in res_body.get("Properties", {}).get("Events", {}).values():
                ev_props = ev.get("Properties", {})
                assert ev_props.get("Method", "").upper() != "OPTIONS"
                assert "/reset" not in ev_props.get("Path", "")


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

    # Verify CodeUri directory and handler entrypoint exist locally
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

    events = props["Events"]
    assert len(events) == 1
    route_props = events["VoiceAlertApi"]["Properties"]
    assert route_props["Path"] == "/voice/alert"
    assert route_props["Method"] == "POST"

    # Least-privilege IAM check (no wildcards on Actions or AdministratorAccess)
    statements = props["Policies"][0]["Statement"]
    assert len(statements) == 1
    stmt = statements[0]
    assert stmt["Effect"] == "Allow"
    assert stmt["Action"] == ["polly:SynthesizeSpeech"]
    assert stmt["Resource"] == "*"

    # Log group name consistency with Lambda FunctionName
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
    assert "ApiBaseUrl" in outputs
    for out_name, out_body in outputs.items():
        out_refs = _collect_refs(out_body) - params
        assert out_refs.issubset(set(resources.keys())), f"Output {out_name} references missing resource"

    assert "FogEscalationStateMachine" not in resources
    assert "StateMachineArn" not in outputs
    assert "CorridorResetFunction" not in resources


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
    # First Choice rule must check IsPresent: false before type checks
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
    ):
        assert f"$.{locked_field}" in eval_text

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
    assert "attribute_exists(PK)" in upd["Parameters"]["ConditionExpression"]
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
