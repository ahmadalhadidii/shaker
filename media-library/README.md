# Video archive assets

The twelve MP4s are remuxed for progressive playback. The matching WebP posters are frames extracted from the corresponding videos, with no source metadata carried over. Maintain the numbered video and poster pairs when replacing media.

The Worker serves byte ranges for these MP4s. When replacing a video, update its exact size in `archive-video-sizes.json` and verify both a range request and playback seeking.
