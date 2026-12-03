import Document from "../models/Document.js";
import Flashcard from "../models/Flashcard.js";
import Quiz from "../models/Quiz.js";  
import {extractTextFromPDF } from '../utils/pdfParser.js';
import {chunkText} from '../utils/textChunker.js';
import fs from 'fs/promises';
import mongoose from "mongoose";
import path from 'path';
import { fileURLToPath } from 'url';
import cloudinary from '../config/cloudinary.js';


//desc upload pdf doc
//@route POST /api/documents/upload
//@access Private
export const uploadDocument = async (req, res, next) => {
  let publicId;
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false, error: 'Please upload a PDF file', statusCode: 400
      });
    }

    const { title } = req.body;
    if (!title) {
      await fs.unlink(req.file.path);
      return res.status(400).json({
        success: false, error: 'Please provide a document title', statusCode: 400
      });
    }

    // Upload to permanent storage
    const result = await cloudinary.uploader.upload(req.file.path, {
      resource_type: 'image', // Cloudinary accepts PDFs under this type
      folder: 'documents',
    });
    publicId = result.public_id;

    const document = await Document.create({
      userId: req.user._id,
      title,
      fileName: req.file.originalname,
      filePath: result.secure_url,
      fileSize: req.file.size,
      status: 'processing'
    });

    processPDF(document._id, req.file.path).catch(err => {
      console.error('PDF processing error:', err);
    });

    res.status(201).json({
      success: true,
      data: document,
      message: 'Document uploaded successfully. Processing in progress...'
    });
  } catch (error) {
    if (req.file) await fs.unlink(req.file.path).catch(() => {});
    if (publicId) await cloudinary.uploader.destroy(publicId).catch(() => {});
    next(error);
  }
};

const processPDF = async (documentId, filePath) => {
  try {
    const { text } = await extractTextFromPDF(filePath);
    const chunks = chunkText(text, 500, 50);

    await Document.findByIdAndUpdate(documentId, {
      extractedText: text, chunks, status: 'ready'
    });
  } catch (error) {
    console.error(`Error processing document ${documentId}:`, error);
    await Document.findByIdAndUpdate(documentId, { status: 'failed' });
  } finally {
    await fs.unlink(filePath).catch(() => {}); // remove temporary copy
  }
};

//get all user doc
//route GET/api/documents
//access Private
export const getDocuments=async(req, res,next)=>{
    try {
  const documents = await Document.aggregate([
    {
      $match: { userId: new mongoose.Types.ObjectId(req.user._id) }
    },
    {
      $lookup: {
        from: 'flashcards',
        localField: '_id',
        foreignField: 'documentId',
        as: 'flashcardSets'
      }
    },
    {
      $lookup: {
        from: 'quizzes',
        localField: '_id',
        foreignField: 'documentId',
        as: 'quizzes'
      }
    },
    {
      $addFields: {
        flashcardCount: { $size: '$flashcardSets' },
        quizCount: { $size: '$quizzes' }
      }
    },
    {
      $project: {
        extractedText: 0,
        chunks: 0,
        flashcardSets: 0,
        quizzes: 0
      }
    },
    {
      $sort: { uploadDate: -1 }
    }
]);
        
    res.status(200).json({
        success:true,
        count:documents.length,
        data:documents
    });
} catch (error) {
  next(error);
}
};

//get all single doc with chunks
//route GET/api/documents/:id
//access Private
export const getDocument=async(req, res,next)=>{
try {
  const document = await Document.findOne({
    _id: req.params.id,
    userId: req.user._id
  });

  if (!document) {
    return res.status(404).json({
      success: false,
      error: 'Document not found',
      statusCode: 404
    });
  }

  // Get counts of associated flashcards and quizzes
  const flashcardCount = await Flashcard.countDocuments({ documentId: document._id, userId: req.user._id });
  const quizCount = await Quiz.countDocuments({ documentId: document._id, userId: req.user._id });

  // Update last accessed
document.lastAccessed = Date.now();
await document.save();

// Combine document data with counts
const documentData = document.toObject();
documentData.flashcardCount = flashcardCount;
documentData.quizCount = quizCount;

res.status(200).json({
  success: true,
  data: documentData
});
} catch(error){
        next(error);
    }        
};

//Delete doc
//route DELETE/api/documents/:id
//access Private
//Delete doc
//route DELETE/api/documents/:id
//access Private
export const deleteDocument = async (req, res, next) => {
  try {
    const document = await Document.findOne({
      _id: req.params.id,
      userId: req.user._id
    });

    if (!document) {
      return res.status(404).json({
        success: false,
        error: 'Document not found',
        statusCode: 404
      });
    }

    // Delete file from Cloudinary
    try {
      const match = new URL(document.filePath).pathname
        .match(/\/upload\/(?:v\d+\/)?(.+)\.pdf$/);
      if (match) await cloudinary.uploader.destroy(match[1]);
    } catch (error) {
      console.error('File deletion failed:', error.message);
    }

    // Delete the database record
    await document.deleteOne();

    res.status(200).json({
      success: true,
      message: 'Document deleted successfully'
    });
  } catch (error) {
    next(error);
  }
};