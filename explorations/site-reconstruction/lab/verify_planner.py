"""Exercise a fresh loopback server independently of any active capture session."""

import json
import logging
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from werkzeug.serving import make_server

import app
from fixture import mixed_media

if __name__ == "__main__":
    app.cv2.setNumThreads(3)
    logging.getLogger("werkzeug").disabled = True
    with TemporaryDirectory() as temp, make_server(app.HOST, 0, app.create_app()) as server:
        spec, files = mixed_media(Path(temp))
        targets = Path(temp, "targets.json")
        targets.write_text(
            json.dumps(
                {
                    "format": "landform-lab-eus-m-1",
                    "frame": "EPSG:26917 NW 100 240 m EUS metres absolute up NAVD88",
                    "accuracy": spec["accuracy"],
                    "targets": {
                        m["id"]: [e + 20, u + 15, s + 20]
                        for m in spec["marks"]
                        for e, u, s in [m["eus"]]
                    },
                }
            )
        )
        app.PORT = server.server_port
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            subprocess.run(["node", "planner.mjs", str(app.PORT), targets, *files], check=True)
        finally:
            server.shutdown()
            thread.join()
