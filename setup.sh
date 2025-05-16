#!/bin/bash

# Create and activate virtual environment if it doesn't exist
if [ ! -d "venv" ]; then
    python -m venv venv
fi
source venv/bin/activate

# Install regular requirements
pip install -r requirements.txt

# Install mediapipe for Apple Silicon
pip install mediapipe 