---
title: What Is RAG, in Plain English
type: blog
url: https://www.brightpath.example/blog/what-is-rag-in-plain-english
---

Published 20 August 2026 · Brightpath editorial team

## The problem RAG solves

Large language models are trained on a huge amount of public text, and they are good at writing, summarising and answering general questions. But they have two big limits. They do not know your private information, such as your company's policies, product manuals or customer history. And when they do not know something, they sometimes produce a confident answer that is simply wrong.

Retrieval-augmented generation, usually called RAG, is the most common way to fix both problems.

## The open-book exam idea

Think of a normal LLM as a student taking a closed-book exam: it answers from memory, and memory can be wrong or out of date. RAG turns it into an open-book exam. Before the model answers, the system finds the most relevant pages from your own documents and hands them to the model along with the question. The model then answers using those pages, and it can even tell you which page each part of the answer came from.

## How a RAG system works, step by step

- Collect the documents: help articles, PDFs, policies, course pages or any text you want the assistant to know.
- Split them into chunks: smaller passages of a few hundred words, so the system can find exactly the relevant part.
- Turn each chunk into an embedding: a list of numbers that captures the meaning of the text, so that passages about similar topics have similar numbers.
- Store the embeddings in a vector store, a database built to find similar items quickly.
- When a question arrives, turn it into an embedding too, and find the chunks closest in meaning.
- Give those chunks to the model with instructions such as "answer only from these passages, and say if the answer is not there".

## Why it works so well

RAG keeps the knowledge outside the model. When a policy changes, you update the document, and the assistant uses the new version straight away, with no retraining. It also makes answers checkable, because each answer can point to its sources. That is why so many customer-support assistants, internal search tools and website chatbots are built this way.

## Where RAG goes wrong

RAG is simple to demo and harder to get right. Common problems include chunks that are too small to carry meaning or too large to be precise, searches that miss passages using different words from the question, and old documents that contradict new ones. Good RAG engineers combine keyword and meaning-based search, re-rank results, keep their documents clean and current, and measure quality with a test set of real questions.

## Is RAG the same as fine-tuning?

No. Fine-tuning changes the model itself by training it on more examples, which is useful for teaching a style or a narrow skill. RAG leaves the model unchanged and gives it the right information at question time. For most business assistants that need to know facts, RAG is cheaper, faster to update and easier to audit.

## Learning to build RAG

RAG is a core module in the Brightpath AI Engineer Program, where you build a document Q&A chatbot with citations and a hybrid-search knowledge assistant, and then learn to evaluate them properly. Working developers can learn the same patterns in a shorter format in the 8-week Generative AI Developer Course. Both courses are taught live on weekends.
