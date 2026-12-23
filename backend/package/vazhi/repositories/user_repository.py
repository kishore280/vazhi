from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from vazhi.storage.postgres.models import User


class UserRepository:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def get_by_email(self, email: str) -> User | None:
        normalized = email.strip().lower()
        result = await self.db.execute(select(User).where(User.email == normalized))
        return result.scalar_one_or_none()

    async def get_by_uid(self, uid: str) -> User | None:
        result = await self.db.execute(select(User).where(User.uid == uid))
        return result.scalar_one_or_none()

    async def create(
        self,
        *,
        uid: str,
        email: str,
        password_hash: str,
        display_name: str = "",
        role: str = "user",
    ) -> User:
        user = User(
            uid=uid,
            email=email.strip().lower(),
            password_hash=password_hash,
            display_name=display_name.strip(),
            role=role,
            is_active=True,
        )
        self.db.add(user)
        await self.db.flush()
        return user
