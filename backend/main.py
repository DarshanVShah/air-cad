from flask import Flask
from flask_socketio import SocketIO, emit
from flask_cors import CORS
import threading
import time

app = Flask(__name__)
CORS(app)
socketio = SocketIO(app, cors_allowed_origins="*")

@app.route('/')
def index():
    return "Gesture 3D Modeler Backend is running."

@socketio.on('connect')
def handle_connect():
    print("Client connected.")
    emit('shape_data', {
        'points': [[0, 0], [1, 0], [1, 1], [0, 1]],
        'extrude': 0.5
    })

# OPTIONAL: send fake shape data every 5 seconds (for testing)
def periodic_emit():
    while True:
        socketio.emit('shape_data', {
            'points': [[0, 0], [1, 0], [1, 1], [0, 1]],
            'extrude': 0.5
        })
        time.sleep(5)

if __name__ == '__main__':
    threading.Thread(target=periodic_emit, daemon=True).start()
    socketio.run(app, port=5000)
