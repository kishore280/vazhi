from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import jwt
import pytest
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from vazhi.auth.security import (
    create_access_token,
    decode_access_token,
    hash_password,
    verify_password,
)


class _FakeSessionCtx:
    def __init__(self, db):
        self._db = db

    async def __aenter__(self):
        return self._db

    async def __aexit__(self, *_args):
        return None


def _fake_manager(db):
    mgr = MagicMock()
    mgr.get_session.return_value = _FakeSessionCtx(db)
    return mgr


def test_password_hash_and_verify():
    hashed = hash_password("super-secret-pass")
    assert hashed.startswith("scrypt$")
    assert verify_password("super-secret-pass", hashed) is True
    assert verify_password("wrong-pass", hashed) is False
    assert verify_password("super-secret-pass", "not-a-hash") is False


def test_jwt_roundtrip_and_tamper_rejection():
    token = create_access_token(uid="usr-123", email="test@example.com", role="user", expires_minutes=10)
    payload = decode_access_token(token)
    assert payload["sub"] == "usr-123"
    assert payload["email"] == "test@example.com"
    assert payload["role"] == "user"

    tampered = token[:-2] + ("AA" if not token.endswith("AA") else "BB")
    with pytest.raises(jwt.InvalidTokenError):
        decode_access_token(tampered)

    expired = create_access_token(uid="usr-123", email="test@example.com", expires_minutes=-1)
    with pytest.raises(jwt.ExpiredSignatureError):
        decode_access_token(expired)


async def test_require_user_valid_and_missing_token():
    from server import auth as server_auth

    with pytest.raises(HTTPException) as exc:
        await server_auth.require_user(credentials=None)
    assert exc.value.status_code == 401

    token = create_access_token(uid="usr-1", email="u@example.com", role="user")
    fake_user = SimpleNamespace(uid="usr-1", email="u@example.com", role="user", is_active=True)
    with (
        patch.object(server_auth, "get_postgres_manager", return_value=_fake_manager(MagicMock())),
        patch.object(server_auth.UserRepository, "get_by_uid", AsyncMock(return_value=fake_user)),
    ):
        resolved = await server_auth.require_user(
            credentials=HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
        )
    assert resolved.uid == "usr-1"


async def test_login_and_register_endpoints():
    from server.routers import auth_router

    pw_hash = hash_password("vazhi-demo-1234")
    demo_user = SimpleNamespace(
        uid="dev-user",
        email="demo@vazhi.ai",
        password_hash=pw_hash,
        display_name="Demo User",
        role="admin",
        is_active=True,
        to_dict=lambda: {"uid": "dev-user", "email": "demo@vazhi.ai", "display_name": "Demo User", "role": "admin"},
    )

    with (
        patch.object(auth_router, "get_postgres_manager", return_value=_fake_manager(MagicMock())),
        patch.object(auth_router.UserRepository, "get_by_email", AsyncMock(return_value=demo_user)),
    ):
        res = await auth_router.login(auth_router.LoginRequest(email="demo@vazhi.ai", password="vazhi-demo-1234"))
        assert res["token_type"] == "bearer"
        assert res["user"]["uid"] == "dev-user"
        assert decode_access_token(res["access_token"])["sub"] == "dev-user"

        with pytest.raises(HTTPException) as exc:
            await auth_router.login(auth_router.LoginRequest(email="demo@vazhi.ai", password="wrong"))
        assert exc.value.status_code == 401
