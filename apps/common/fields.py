"""
Case-insensitive text fields backed by Postgres `citext` (§3.1, LLD-mandated on
app_user.email, login_audit.email_attempted, patient.contact_email,
document_access_log.user_email).

Django removed `django.contrib.postgres.fields.CIText*` in favor of
collation-based case-insensitivity, but the LLD specifies the literal `citext`
column type, so this reimplements the same one-line mixin Django used to ship.
"""
from __future__ import annotations

from django.db import models


class CIText:
    def db_type(self, connection):
        return "citext"


class CITextField(CIText, models.TextField):
    pass


class CIEmailField(CIText, models.EmailField):
    pass
