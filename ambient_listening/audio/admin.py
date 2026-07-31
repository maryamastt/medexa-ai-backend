from django.contrib import admin

from .models import AudioSegment, AudioSession

admin.site.register(AudioSession)
admin.site.register(AudioSegment)
