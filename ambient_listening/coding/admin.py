from django.contrib import admin

from .models import AttestedCode, ProposedCode

admin.site.register(ProposedCode)
admin.site.register(AttestedCode)
