"""
WP-41 profile registry.

Holds, per (resourceType, version): the JSON profile document (see
apps/group_d/profiles/*.json), the Pydantic canonical type used for
structural/cardinality checks, and any resource-specific invariant callables
(apps/group_d/validation/invariants.py). A versioned profile set is a WP-41
requirement (MEDEXA-GROUP-D-CANONICAL-FHIR-REFERENCE.md §13).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Type

from pydantic import BaseModel


@dataclass
class RegisteredProfile:
    resource_type: str
    version: str
    profile: dict
    pydantic_type: Type[BaseModel]
    invariants: list[Callable[[dict], list]] = field(default_factory=list)


class ProfileRegistry:
    def __init__(self) -> None:
        self._profiles: dict[tuple[str, str], RegisteredProfile] = {}
        self._latest_version: dict[str, str] = {}

    def register(
        self,
        *,
        resource_type: str,
        version: str,
        profile: dict,
        pydantic_type: Type[BaseModel],
        invariants: list[Callable[[dict], list]] | None = None,
    ) -> None:
        key = (resource_type, version)
        self._profiles[key] = RegisteredProfile(
            resource_type=resource_type,
            version=version,
            profile=profile,
            pydantic_type=pydantic_type,
            invariants=invariants or [],
        )
        self._latest_version[resource_type] = version

    def get(self, resource_type: str, version: str | None = None) -> RegisteredProfile | None:
        if version is None:
            version = self._latest_version.get(resource_type)
            if version is None:
                return None
        return self._profiles.get((resource_type, version))

    def is_registered(self, resource_type: str, version: str | None = None) -> bool:
        return self.get(resource_type, version) is not None

    def registered_resource_types(self) -> list[str]:
        return sorted(self._latest_version.keys())

    def clear(self) -> None:
        """Test-only escape hatch to reset global state between test cases."""
        self._profiles.clear()
        self._latest_version.clear()


registry = ProfileRegistry()
