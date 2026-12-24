from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from vazhi.auth.security import create_access_token, hash_password, verify_password
from vazhi.config import settings
from vazhi.repositories.user_repository import UserRepository
from vazhi.storage.postgres.manager import get_postgres_manager
from vazhi.storage.postgres.models import User

from server.auth import require_user
from server.rate_limit import enforce_rate_limit, get_client_ip

router = APIRouter(prefix="/api/auth", tags=["auth"])


class RegisterRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=6, max_length=128)
    display_name: str = Field(default="", max_length=120)


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=1, max_length=128)


def _normalize_email(email: str) -> str:
    normalized = email.strip().lower()
    if "@" not in normalized or "." not in normalized.split("@", 1)[-1]:
        raise HTTPException(status_code=422, detail="Please enter a valid email address")
    return normalized


@router.post("/register")
async def register(body: RegisterRequest, request: Request):
    enforce_rate_limit(
        "register",
        get_client_ip(request),
        limit=settings.rate_limit_register_per_hour,
        window_seconds=3600,
    )
    email = _normalize_email(body.email)
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        repo = UserRepository(db)
        if await repo.get_by_email(email) is not None:
            raise HTTPException(status_code=409, detail="An account with this email already exists")
        user = await repo.create(
            uid=f"usr-{uuid.uuid4().hex[:16]}",
            email=email,
            password_hash=hash_password(body.password),
            display_name=body.display_name or email.split("@", 1)[0],
            role="user",
        )
        await db.commit()

    token = create_access_token(uid=user.uid, email=user.email, role=user.role)
    return {"access_token": token, "token_type": "bearer", "user": user.to_dict()}


@router.post("/login")
async def login(body: LoginRequest):
    email = _normalize_email(body.email)
    manager = get_postgres_manager()
    async with manager.get_session() as db:
        user = await UserRepository(db).get_by_email(email)

    if user is None or not user.is_active or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid email or password")

    token = create_access_token(uid=user.uid, email=user.email, role=user.role)
    return {"access_token": token, "token_type": "bearer", "user": user.to_dict()}


@router.get("/me")
async def me(user: User = Depends(require_user)):
    return {"user": user.to_dict()}
