#!/usr/bin/env bash
# Hold a note up to the webcam, then read it. Usage: capture.sh name
set -e
cd "$(dirname "$0")"; mkdir -p photos
name="${1:-note_$(date +%H%M%S)}"; out="photos/$name.jpg"
for i in 3 2 1; do echo "Hold up the note... $i"; sleep 1; done
ffmpeg -loglevel error -y -f v4l2 -input_format mjpeg -video_size 1920x1080 -i /dev/video0 \
  -vf "select=gte(n\,25)" -frames:v 1 "$out"
echo "Saved $out"
../.venv/bin/python read_note.py "$out"
