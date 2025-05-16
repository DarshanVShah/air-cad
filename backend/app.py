from flask import Flask, request, jsonify
from flask_cors import CORS
import cv2
import numpy as np
import base64
from vision.hand_tracker import HandTracker

app = Flask(__name__)
CORS(app)

# Initialize hand tracker
hand_tracker = HandTracker()

@app.route('/api/hand-tracking', methods=['POST'])
def hand_tracking():
    try:
        # Get the image data from the request
        data = request.json
        image_data = data.get('image')
        
        if not image_data:
            return jsonify({'error': 'No image data provided'}), 400
        
        # Decode base64 image
        encoded_data = image_data.split(',')[1] if ',' in image_data else image_data
        nparr = np.frombuffer(base64.b64decode(encoded_data), np.uint8)
        frame = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
        
        if frame is None:
            return jsonify({'error': 'Invalid image data'}), 400
        
        # Process the frame and get hand landmarks and gestures
        tracking_data, landmarks = hand_tracker.process_frame(frame)
        
        # Format response to match frontend expectations
        response = {
            'success': True,
            'tracking_data': {
                'gestures': tracking_data['gestures'],
                'hands': tracking_data['hands']
            }
        }
        
        return jsonify(response)
        
    except Exception as e:
        print(f"Error processing request: {str(e)}")  # Add logging
        return jsonify({'error': str(e)}), 500

if __name__ == '__main__':
    app.run(debug=True, host='0.0.0.0', port=5001) 