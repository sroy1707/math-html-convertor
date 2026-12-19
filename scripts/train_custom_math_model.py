#!/usr/bin/env python3
"""
Standalone PyTorch Deep Learning Model for Mathematical Equation Recognition.
100% Free, Private, and Offline - No paid APIs (like Mathpix).

Features:
1. Synthetic Math Equation Dataset Generator (automatically generates training pairs).
2. Deep Learning Architecture:
   - CNN/ResNet Vision Backbone (spatial visual features extractor)
   - 2D Positional Encoding
   - Multi-Head Transformer Decoder with Cross-Attention (LaTeX token sequence generator)
3. End-to-end Training Loop with Cross-Entropy Loss & AdamW.
4. Checkpoint saving and loading for offline inference.

Usage:
  - Generate 500 synthetic equations and train for 5 epochs:
      python scripts/train_custom_math_model.py --train --generate 500 --epochs 5

  - Run prediction on an equation image:
      python scripts/train_custom_math_model.py --predict path/to/image.png
"""

import argparse
import json
import math
import os
import random
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFont

try:
    import torch
    import torch.nn as nn
    import torch.optim as optim
    from torch.utils.data import DataLoader, Dataset
    import torchvision.transforms as T
except ImportError:
    print("Error: PyTorch and torchvision are required. Install with: pip install torch torchvision")
    sys.exit(1)

# Default vocabulary tokens for math LaTeX
MATH_VOCAB = [
    "<pad>", "<sos>", "<eos>", "<unk>",
    "0", "1", "2", "3", "4", "5", "6", "7", "8", "9",
    "+", "-", "=", "*", "/", "(", ")", "[", "]", "{", "}",
    "^", "_", ",", ".", "<", ">", "!", ":", ";", "|",
    "x", "y", "z", "a", "b", "c", "d", "e", "f", "g", "h", "k", "m", "n", "p", "q", "r", "s", "t", "u", "v", "w",
    "\\frac", "\\sqrt", "\\int", "\\sum", "\\prod", "\\lim", "\\pm", "\\mp",
    "\\times", "\\div", "\\cdot", "\\le", "\\ge", "\\neq", "\\approx", "\\infty",
    "\\alpha", "\\beta", "\\gamma", "\\delta", "\\theta", "\\lambda", "\\pi", "\\sigma", "\\omega", "\\phi",
    "\\sin", "\\cos", "\\tan", "\\log", "\\ln", "\\to", "\\partial", "\\mathbf"
]


class MathTokenizer:
    def __init__(self, vocab: List[str] = MATH_VOCAB):
        self.vocab = list(vocab)
        self.token2id = {tok: idx for idx, tok in enumerate(self.vocab)}
        self.id2token = {idx: tok for idx, tok in enumerate(self.vocab)}
        self.pad_id = self.token2id["<pad>"]
        self.sos_id = self.token2id["<sos>"]
        self.eos_id = self.token2id["<eos>"]
        self.unk_id = self.token2id["<unk>"]

    def tokenize(self, text: str) -> List[str]:
        tokens = []
        i = 0
        n = len(text)
        while i < n:
            if text[i].isspace():
                i += 1
                continue
            if text[i] == "\\":
                j = i + 1
                while j < n and text[j].isalpha():
                    j += 1
                tok = text[i:j]
                tokens.append(tok)
                i = j
            else:
                tokens.append(text[i])
                i += 1
        return tokens

    def encode(self, text: str, max_len: int = 64) -> List[int]:
        tokens = self.tokenize(text)
        ids = [self.sos_id]
        for tok in tokens:
            ids.append(self.token2id.get(tok, self.unk_id))
            if len(ids) >= max_len - 1:
                break
        ids.append(self.eos_id)
        while len(ids) < max_len:
            ids.append(self.pad_id)
        return ids

    def decode(self, token_ids: List[int]) -> str:
        words = []
        for tid in token_ids:
            if tid == self.eos_id:
                break
            if tid in (self.sos_id, self.pad_id):
                continue
            tok = self.id2token.get(tid, "")
            words.append(tok)
        return "".join(words)


# --- 2. Deep Learning Neural Network Architecture ---

class PositionalEncoding2D(nn.Module):
    """Adds 2D spatial coordinate awareness to CNN visual feature maps."""
    def __init__(self, d_model: int, max_h: int = 32, max_w: int = 128):
        super().__init__()
        self.d_model = d_model
        pe = torch.zeros(d_model, max_h, max_w)
        d_model_half = d_model // 2

        div_term = torch.exp(torch.arange(0, d_model_half, 2).float() * (-math.log(10000.0) / d_model_half))
        pos_y = torch.arange(0, max_h).unsqueeze(1).float()
        pos_x = torch.arange(0, max_w).unsqueeze(1).float()

        pe[0:d_model_half:2, :, :] = torch.sin(pos_y * div_term).unsqueeze(2).repeat(1, 1, max_w)
        pe[1:d_model_half:2, :, :] = torch.cos(pos_y * div_term).unsqueeze(2).repeat(1, 1, max_w)
        pe[d_model_half::2, :, :] = torch.sin(pos_x * div_term).unsqueeze(1).repeat(1, max_h, 1)
        pe[d_model_half + 1::2, :, :] = torch.cos(pos_x * div_term).unsqueeze(1).repeat(1, max_h, 1)

        self.register_buffer("pe", pe.unsqueeze(0))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        b, c, h, w = x.shape
        return x + self.pe[:, :, :h, :w]


class CustomMathOCRModel(nn.Module):
    """
    CNN Vision Encoder + Transformer Decoder for end-to-end Math Recognition.
    """
    def __init__(self, vocab_size: int, d_model: int = 256, nhead: int = 4, num_decoder_layers: int = 3):
        super().__init__()
        self.d_model = d_model

        # Convolutional Feature Extractor
        self.encoder = nn.Sequential(
            nn.Conv2d(1, 64, kernel_size=3, stride=1, padding=1),
            nn.BatchNorm2d(64),
            nn.ReLU(inplace=True),
            nn.MaxPool2d(2, 2),  # (H/2, W/2)

            nn.Conv2d(64, 128, kernel_size=3, stride=1, padding=1),
            nn.BatchNorm2d(128),
            nn.ReLU(inplace=True),
            nn.MaxPool2d(2, 2),  # (H/4, W/4)

            nn.Conv2d(128, d_model, kernel_size=3, stride=1, padding=1),
            nn.BatchNorm2d(d_model),
            nn.ReLU(inplace=True),
            nn.MaxPool2d((2, 1), (2, 1)),  # (H/8, W/4)
        )

        self.pos_encoder_2d = PositionalEncoding2D(d_model)

        # Token Embedding and Positional Encoding for LaTeX Decoder
        self.token_embedding = nn.Embedding(vocab_size, d_model)
        self.decoder_pos = nn.Parameter(torch.randn(1, 128, d_model))

        # Transformer Decoder with Cross-Attention
        decoder_layer = nn.TransformerDecoderLayer(d_model=d_model, nhead=nhead, dim_feedforward=512, batch_first=True)
        self.transformer_decoder = nn.TransformerDecoder(decoder_layer, num_layers=num_decoder_layers)

        self.fc_out = nn.Linear(d_model, vocab_size)

    def encode(self, images: torch.Tensor) -> torch.Tensor:
        # images: [B, 1, H, W]
        feats = self.encoder(images)  # [B, d_model, H', W']
        feats = self.pos_encoder_2d(feats)
        B, C, H, W = feats.shape
        memory = feats.flatten(2).permute(0, 2, 1)  # [B, H'*W', d_model]
        return memory

    def forward(self, images: torch.Tensor, tgt_tokens: torch.Tensor) -> torch.Tensor:
        # tgt_tokens: [B, S]
        memory = self.encode(images)
        seq_len = tgt_tokens.size(1)

        tgt_embed = self.token_embedding(tgt_tokens) + self.decoder_pos[:, :seq_len, :]

        tgt_mask = nn.Transformer.generate_square_subsequent_mask(seq_len).to(images.device)
        out = self.transformer_decoder(tgt=tgt_embed, memory=memory, tgt_mask=tgt_mask)
        logits = self.fc_out(out)
        return logits

    def generate(self, images: torch.Tensor, tokenizer: MathTokenizer, max_len: int = 64) -> List[str]:
        self.eval()
        device = images.device
        with torch.no_grad():
            memory = self.encode(images)
            b = images.size(0)
            generated_ids = torch.full((b, 1), tokenizer.sos_id, dtype=torch.long, device=device)

            for _ in range(max_len):
                seq_len = generated_ids.size(1)
                tgt_embed = self.token_embedding(generated_ids) + self.decoder_pos[:, :seq_len, :]
                tgt_mask = nn.Transformer.generate_square_subsequent_mask(seq_len).to(device)
                out = self.transformer_decoder(tgt=tgt_embed, memory=memory, tgt_mask=tgt_mask)
                next_logits = self.fc_out(out[:, -1, :])
                next_tokens = next_logits.argmax(dim=-1, keepdim=True)
                generated_ids = torch.cat([generated_ids, next_tokens], dim=1)

            results = []
            for row in generated_ids.cpu().numpy():
                results.append(tokenizer.decode(row))
            return results


# --- 3. Synthetic Math Equation Dataset Generator ---

TEMPLATE_EQUATIONS = [
    "a^2 + b^2 = c^2",
    "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}",
    "E = mc^2",
    "f(x) = x^2 + 2x + 1",
    "y = mx + c",
    "\\int x dx = \\frac{x^2}{2} + C",
    "\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1",
    "\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}",
    "A = \\pi r^2",
    "\\sqrt{x^2 + y^2}",
    "\\frac{a}{b} + \\frac{c}{d} = \\frac{ad + bc}{bd}",
    "\\sin^2 \\theta + \\cos^2 \\theta = 1",
]


def render_equation_image(latex_str: str, width: int = 320, height: int = 64) -> Image.Image:
    """Renders a simple equation onto an image canvas with realistic text."""
    img = Image.new("L", (width, height), color=255)
    draw = ImageDraw.Draw(img)

    display_text = latex_str.replace("\\frac", "").replace("\\sqrt", "√").replace("\\pm", "±").replace("\\times", "×")
    display_text = display_text.replace("{", "").replace("}", "")

    # Draw centered text
    x = random.randint(15, 30)
    y = random.randint(15, 25)
    draw.text((x, y), display_text, fill=0)

    # Add light synthetic noise & variations
    if random.random() > 0.5:
        # Slight line or dot noise
        for _ in range(random.randint(2, 6)):
            px = random.randint(0, width - 1)
            py = random.randint(0, height - 1)
            draw.point((px, py), fill=random.randint(100, 200))

    return img


class MathEquationDataset(Dataset):
    def __init__(self, data_pairs: List[Tuple[Image.Image, str]], tokenizer: MathTokenizer, max_len: int = 64):
        self.data_pairs = data_pairs
        self.tokenizer = tokenizer
        self.max_len = max_len
        self.transform = T.Compose([
            T.Resize((64, 320)),
            T.ToTensor(),
            T.Normalize(mean=[0.5], std=[0.5])
        ])

    def __len__(self):
        return len(self.data_pairs)

    def __getitem__(self, idx):
        img, latex = self.data_pairs[idx]
        img_tensor = self.transform(img)
        token_ids = torch.tensor(self.tokenizer.encode(latex, max_len=self.max_len), dtype=torch.long)
        return img_tensor, token_ids


# --- 4. Training Loop ---

def train_model(epochs: int = 5, num_samples: int = 500, checkpoint_path: str = "checkpoints/custom_math_model.pt"):
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"Starting training on device: {device}")

    tokenizer = MathTokenizer()
    print(f"Generating {num_samples} synthetic training equations...")
    data_pairs = []
    for _ in range(num_samples):
        eq = random.choice(TEMPLATE_EQUATIONS)
        img = render_equation_image(eq)
        data_pairs.append((img, eq))

    dataset = MathEquationDataset(data_pairs, tokenizer)
    dataloader = DataLoader(dataset, batch_size=16, shuffle=True)

    model = CustomMathOCRModel(vocab_size=len(tokenizer.vocab)).to(device)
    optimizer = optim.AdamW(model.parameters(), lr=1e-3, weight_decay=1e-4)
    criterion = nn.CrossEntropyLoss(ignore_index=tokenizer.pad_id)

    model.train()
    for epoch in range(1, epochs + 1):
        total_loss = 0.0
        for batch_imgs, batch_tokens in dataloader:
            batch_imgs = batch_imgs.to(device)
            batch_tokens = batch_tokens.to(device)

            # Teacher forcing inputs and targets
            tgt_in = batch_tokens[:, :-1]
            tgt_out = batch_tokens[:, 1:]

            optimizer.zero_grad()
            logits = model(batch_imgs, tgt_in)
            loss = criterion(logits.reshape(-1, logits.size(-1)), tgt_out.reshape(-1))
            loss.backward()
            optimizer.step()

            total_loss += loss.item()

        avg_loss = total_loss / len(dataloader)
        print(f"Epoch [{epoch}/{epochs}] - Loss: {avg_loss:.4f}")

    # Save checkpoint
    os.makedirs(os.path.dirname(checkpoint_path), exist_ok=True)
    torch.save({
        "model_state": model.state_dict(),
        "vocab": tokenizer.vocab,
    }, checkpoint_path)
    print(f"✓ Model successfully trained and saved to: {checkpoint_path}")


def predict_image(image_path: str, checkpoint_path: str = "checkpoints/custom_math_model.pt") -> str:
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if not os.path.exists(checkpoint_path):
        raise FileNotFoundError(f"Checkpoint not found at: {checkpoint_path}. Train the model first.")

    checkpoint = torch.load(checkpoint_path, map_location=device)
    tokenizer = MathTokenizer(checkpoint["vocab"])
    model = CustomMathOCRModel(vocab_size=len(tokenizer.vocab)).to(device)
    model.load_state_dict(checkpoint["model_state"])

    img = Image.open(image_path).convert("L")
    transform = T.Compose([
        T.Resize((64, 320)),
        T.ToTensor(),
        T.Normalize(mean=[0.5], std=[0.5])
    ])
    tensor = transform(img).unsqueeze(0).to(device)

    results = model.generate(tensor, tokenizer)
    return results[0]


def main():
    parser = argparse.ArgumentParser(description="Custom PyTorch Math to LaTeX Deep Learning Engine.")
    parser.add_argument("--train", action="store_true", help="Train custom deep learning model.")
    parser.add_argument("--generate", type=int, default=500, help="Number of synthetic samples to generate.")
    parser.add_argument("--epochs", type=int, default=5, help="Number of training epochs.")
    parser.add_argument("--predict", type=str, help="Image file path to predict LaTeX for.")
    parser.add_argument("--checkpoint", type=str, default="checkpoints/custom_math_model.pt", help="Path to checkpoint file.")

    args = parser.parse_args()

    if args.train:
        train_model(epochs=args.epochs, num_samples=args.generate, checkpoint_path=args.checkpoint)
    elif args.predict:
        try:
            pred = predict_image(args.predict, checkpoint_path=args.checkpoint)
            print(f"Predicted LaTeX: {pred}")
        except Exception as err:
            print(f"Prediction error: {err}", file=sys.stderr)
            sys.exit(1)
    else:
        parser.print_help()


if __name__ == "__main__":
    main()
