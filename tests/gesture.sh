#!/usr/bin/env bash
# Do a gesture at the webcam; grabs 6 frames over ~1.5 s and asks the model. Usage: gesture.sh name
set -e
cd "$(dirname "$0")"; name="${1:-g_$(date +%H%M%S)}"; dir="gestures/$name"; mkdir -p "$dir"; rm -f "$dir"/*.jpg
for i in 3 2 1; do echo "Get ready... $i"; sleep 1; done; echo "GO"
ffmpeg -loglevel error -y -f v4l2 -input_format mjpeg -video_size 1280x720 -framerate 30 -i /dev/video0 \
  -vf "select=gte(n\,20),fps=4" -frames:v 6 "$dir/f%d.jpg"
echo "Saved $dir"
../.venv/bin/python gesture.py "$dir"/f*.jpg
