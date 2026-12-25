#!/usr/bin/env sh
# Makes assets/fonts/ from the typefaces in node_modules: the same drawings, with
# Latin only. Needs hb-subset (brew install harfbuzz). Run it from frontend/mobile
# after one of the @expo-google-fonts packages changes; the results are committed.
#
# Kept: every letter of English, French, Hausa, Igbo, Yoruba and the rest of
# Europe's Latin alphabets with their marks, Vietnamese, punctuation, currency
# signs (the naira among them), arrows and simple signs. Left out: Greek and
# Cyrillic, which Android then draws with its own font, spare letter shapes, and
# instructions for screens from before phones.
#
# Lora stays whole: its licence reserves the name for the unchanged font.
set -eu
from=node_modules/@expo-google-fonts
to=assets/fonts
letters='U+0000-02FF,U+0300-036F,U+1E00-1EFF,U+2000-23FF,U+25A0-27BF,U+FB00-FB06,U+FFFD'
mkdir -p "$to"
for font in \
  inter/400Regular/Inter_400Regular inter/500Medium/Inter_500Medium inter/600SemiBold/Inter_600SemiBold \
  anton/400Regular/Anton_400Regular \
  inconsolata/400Regular/Inconsolata_400Regular inconsolata/600SemiBold/Inconsolata_600SemiBold; do
  hb-subset "$from/$font.ttf" --unicodes="$letters" --layout-features+=tnum,pnum,lnum,onum,case,zero,frac,sups,subs \
    --no-hinting --output-file="$to/$(basename "$font").ttf"
done
for family in inter anton inconsolata; do cp "$from/$family/LICENSE_FONT" "$to/OFL-$family.txt"; done
ls -l "$to"
