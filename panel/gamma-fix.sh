#!/bin/sh
# UAI Smart Export — Viewer Gamma 1.96 helper (1.11.0).
# Premiere 27 unloads every panel when its last project closes, so the panel cannot rewrite + reopen by itself.
# This runs detached: waits for the marker that host.jsx writes right after the project closed, backs the project
# up, sets every ColorManagementSettings sdrGamma to 196 (adds it where missing) and reopens the project.
# args: <project.prproj> <marker file> <Premiere .app path or ""> <backup dir>
F="$1"; M="$2"; APP="$3"; B="$4"
i=0
while [ ! -f "$M" ] && [ ! -f "$M.cancel" ] && [ $i -lt 120 ]; do sleep 0.5; i=$((i+1)); done
[ -f "$M" ] || { rm -f "$M.cancel"; exit 1; }
sleep 1
mkdir -p "$B" && cp "$F" "$B/$(basename "$F" .prproj)_$(date +%s).prproj" || { rm -f "$M"; exit 1; }
T="$F.uai_gamma_tmp"
FIX='s/<ColorManagementSettings>\{(?![^<]*sdrGamma)(&quot;)/<ColorManagementSettings>{&quot;sdrGamma&quot;:196,&quot;/g;
     s/<ColorManagementSettings>\{(?![^<]*sdrGamma)"/<ColorManagementSettings>{"sdrGamma":196,"/g;
     s/((?:&quot;|")sdrGamma(?:&quot;|")\s*:\s*)\d+/${1}196/g'
if gzip -t "$F" 2>/dev/null; then gzip -dc "$F" | /usr/bin/perl -pe "$FIX" | gzip -c > "$T"
else /usr/bin/perl -pe "$FIX" "$F" > "$T"; fi
if [ -s "$T" ]; then mv -f "$T" "$F"; else rm -f "$T"; fi
rm -f "$M"
if [ -n "$APP" ] && [ -d "$APP" ]; then /usr/bin/open -a "$APP" "$F"; else /usr/bin/open "$F"; fi
