import cv2
import requests
import base64
import json
import numpy as np
import time

def encode_image(frame):
    """Convert an image frame to base64 string"""
    _, buffer = cv2.imencode('.jpg', frame)
    return base64.b64encode(buffer).decode('utf-8')

def draw_landmarks(frame, landmarks):
    """Draw landmarks on the frame"""
    height, width = frame.shape[:2]
    for hand in landmarks:
        for landmark in hand:
            x, y = int(landmark['x'] * width), int(landmark['y'] * height)
            cv2.circle(frame, (x, y), 5, (0, 255, 0), -1)
    return frame

def main():
    # Initialize webcam
    cap = cv2.VideoCapture(0)
    
    if not cap.isOpened():
        print("Error: Could not open webcam")
        return

    print("Press 'q' to quit")
    
    while True:
        ret, frame = cap.read()
        if not ret:
            print("Error: Could not read frame")
            break

        # Encode and send the frame
        encoded_image = encode_image(frame)
        
        try:
            response = requests.post(
                'http://localhost:5001/api/hand-tracking',
                json={'image': encoded_image},
                timeout=1
            )
            
            if response.status_code == 200:
                result = response.json()
                if result['success'] and result['hand_landmarks']:
                    # Draw landmarks on the frame
                    frame = draw_landmarks(frame, result['hand_landmarks'])
                    print(f"Detected {len(result['hand_landmarks'])} hands")
            else:
                print(f"Error: {response.status_code}")
                
        except requests.exceptions.RequestException as e:
            print(f"Request error: {e}")

        # Display the frame
        cv2.imshow('Hand Tracking Test', frame)

        # Break the loop if 'q' is pressed
        if cv2.waitKey(1) & 0xFF == ord('q'):
            break

        # Small delay to prevent overwhelming the server
        time.sleep(0.1)

    cap.release()
    cv2.destroyAllWindows()

if __name__ == "__main__":
    main() 